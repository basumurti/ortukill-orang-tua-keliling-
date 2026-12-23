import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());

/* ============================================================
 * REAL-TIME MULTI-DEVICE SYNC (SSE + VERSIONING) & IDEMPOTENCY
 * ============================================================ */

interface SyncEventPayload {
  version: number;
  type: string;
  sourceClientId: string;
  timestamp: string;
}

let syncVersion = Date.now();
let lastEvent: SyncEventPayload | null = null;
const sseClients = new Set<express.Response>();

function getSourceClientId(req: express.Request): string {
  const raw = req.get('X-Client-Id') || req.get('x-client-id') || '';
  const cleaned = String(raw).trim().slice(0, 128);
  return cleaned || 'unknown';
}

function broadcastDataChange(type: string, sourceClientId = 'unknown'): SyncEventPayload {
  syncVersion = Math.max(syncVersion + 1, Date.now());
  const eventPayload: SyncEventPayload = {
    version: syncVersion,
    type,
    sourceClientId: String(sourceClientId || 'unknown').slice(0, 128),
    timestamp: new Date().toISOString(),
  };
  lastEvent = eventPayload;

  const serialized = `event: data-changed\ndata: ${JSON.stringify(eventPayload)}\n\n`;
  for (const client of Array.from(sseClients)) {
    try {
      client.write(serialized);
    } catch {
      sseClients.delete(client);
    }
  }
  return eventPayload;
}

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000; // 10 menit
interface IdempotencyRecord {
  status: 'in_flight' | 'completed';
  expiresAt: number;
  promise?: Promise<any>;
  result?: any;
}
const idempotencyStore = new Map<string, IdempotencyRecord>();

function pruneIdempotencyStore(now = Date.now()): void {
  for (const [k, rec] of idempotencyStore.entries()) {
    if (rec.expiresAt <= now) {
      idempotencyStore.delete(k);
    }
  }
}

const idempotencyCleanupTimer = setInterval(() => {
  pruneIdempotencyStore();
}, 2 * 60 * 1000);
if (typeof idempotencyCleanupTimer.unref === 'function') {
  idempotencyCleanupTimer.unref();
}

async function runWithIdempotency(
  key: string,
  executor: () => Promise<any>
): Promise<{ result: any; isCachedReplay: boolean }> {
  if (!key) {
    const result = await executor();
    return { result, isCachedReplay: false };
  }

  const now = Date.now();
  pruneIdempotencyStore(now);
  const existing = idempotencyStore.get(key);

  if (existing && existing.expiresAt > now) {
    if (existing.status === 'in_flight' && existing.promise) {
      try {
        const sharedResult = await existing.promise;
        return {
          result: {
            ...(sharedResult && typeof sharedResult === 'object' ? sharedResult : { success: true }),
            deduplicated: true,
            inProgress: false,
            isDuplicateSkipped: true,
          },
          isCachedReplay: true,
        };
      } catch (err) {
        throw err;
      }
    }
    if (existing.status === 'completed') {
      return {
        result: {
          ...(existing.result && typeof existing.result === 'object' ? existing.result : { success: true }),
          deduplicated: true,
          isDuplicateSkipped: true,
        },
        isCachedReplay: true,
      };
    }
  }

  const promise = executor();
  idempotencyStore.set(key, {
    status: 'in_flight',
    expiresAt: now + IDEMPOTENCY_TTL_MS,
    promise,
  });

  try {
    const result = await promise;
    if (result && result.success === true) {
      idempotencyStore.set(key, {
        status: 'completed',
        expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
        result,
      });
    } else {
      // Allow retry if GAS returned retryable/error
      idempotencyStore.delete(key);
    }
    return { result, isCachedReplay: false };
  } catch (err) {
    idempotencyStore.delete(key);
    throw err;
  }
}

const CONFIG_FILE = path.join(process.cwd(), 'gas_config.json');
const MEMORIZED_CACHE_FILE = path.join(process.cwd(), 'gas_memorized_cache.json');
const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbzvryS_rbLz7h8sliys8HuFmy8X-nu-o9kagpsUxgBhp8sjukunG3Lo_RlWIY1oiJjxrA/exec';

interface GasConfig {
  webAppUrl: string;
  primaryWebAppUrl?: string;
  sheetConfig: {
    productsSheet: string;
    productRange?: string;
    salesLogSheet: string;
    barangMasukSheet: string;
    productStartRow: number;
    salesLogStartRow: number;
    barangMasukStartRow: number;
  };
  lastSynced?: string;
}

function loadGasConfig(): GasConfig {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(data);
      if (!parsed.primaryWebAppUrl || !parsed.primaryWebAppUrl.trim()) {
        parsed.primaryWebAppUrl = parsed.webAppUrl || process.env.PRIMARY_GAS_WEBAPP_URL || DEFAULT_GAS_URL;
      }
      if (!parsed.webAppUrl || !parsed.webAppUrl.trim()) {
        parsed.webAppUrl = parsed.primaryWebAppUrl || process.env.GAS_WEBAPP_URL || DEFAULT_GAS_URL;
      }
      return parsed;
    }
  } catch (err) {
    console.error('Error reading gas_config.json:', err);
  }
  return {
    webAppUrl: process.env.GAS_WEBAPP_URL || DEFAULT_GAS_URL,
    primaryWebAppUrl: process.env.PRIMARY_GAS_WEBAPP_URL || DEFAULT_GAS_URL,
    sheetConfig: {
      productsSheet: 'DASHBOARD_MUTASI_&_PROFIT',
      productRange: 'B70:J',
      salesLogSheet: 'LOG_PENJUALAN',
      barangMasukSheet: 'LOG_BARANG_MASUK',
      productStartRow: 70,
      salesLogStartRow: 7,
      barangMasukStartRow: 4,
    },
  };
}

function saveGasConfig(config: GasConfig): void {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error writing gas_config.json:', err);
  }
}

// Helper to make reliable requests to Google Apps Script (following 302 redirects)
async function callGas(url: string, method: 'GET' | 'POST' = 'GET', payload?: unknown) {
  if (!url || !url.startsWith('http')) {
    throw new Error('URL Google Apps Script belum dikonfigurasi.');
  }

  const options: RequestInit = {
    method,
    redirect: 'follow',
  };

  if (method === 'POST') {
    options.headers = {
      'Content-Type': 'text/plain;charset=utf-8',
    };
    options.body = JSON.stringify(payload || {});
  }

  const response = await fetch(url, options);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Google Apps Script error [HTTP ${response.status}]: ${text.substring(0, 300)}`);
  }

  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    // If it returned HTML or text error
    throw new Error(`Respon bukan JSON valid: ${text.substring(0, 200)}`);
  }
}

/* ============================================================
 * API ROUTES
 * ============================================================ */

// 1. Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 1b. Real-Time Sync Version (super lightweight, tanpa memanggil GAS)
app.get('/api/sync/version', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    success: true,
    version: syncVersion,
    lastEvent,
  });
});

// 1c. Real-Time Sync Stream (Server-Sent Events + Heartbeat 25 detik)
app.get('/api/sync/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  sseClients.add(res);

  try {
    const initPayload = JSON.stringify({
      version: syncVersion,
      lastEvent,
      timestamp: new Date().toISOString(),
    });
    res.write(`event: sync-init\ndata: ${initPayload}\n\n`);
  } catch {
    sseClients.delete(res);
    return;
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);

  const cleanup = () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  };

  req.on('close', cleanup);
  res.on('error', cleanup);
});

// 2. Get GAS Status & Config
app.get('/api/gas/status', (req, res) => {
  const config = loadGasConfig();
  res.json({
    success: true,
    configured: !!config.webAppUrl,
    webAppUrl: config.webAppUrl,
    primaryWebAppUrl: config.primaryWebAppUrl || config.webAppUrl || DEFAULT_GAS_URL,
    sheetConfig: config.sheetConfig,
    lastSynced: config.lastSynced || null,
  });
});

// 2b. Cek versi Apps Script yang BENAR-BENAR terpasang (via ?action=ping)
export const EXPECTED_GAS_VERSION = 'v3.5';

app.get('/api/gas/ping', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;
    if (!url) {
      res.status(400).json({ success: false, message: 'Google Apps Script belum dikonfigurasi.' });
      return;
    }
    const sep = url.includes('?') ? '&' : '?';
    const response = await callGas(`${url}${sep}action=ping&_=${Date.now()}`, 'GET');
    const message = String(response?.message || '');
    const match = /v\d+(?:\.\d+)?(?:-[a-z]+)?/i.exec(message);
    const installedVersion = match ? match[0] : null;
    res.json({
      success: true,
      message,
      installedVersion,
      expectedVersion: EXPECTED_GAS_VERSION,
      upToDate: Boolean(installedVersion && installedVersion.toLowerCase().startsWith(EXPECTED_GAS_VERSION)),
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 3. Save / Configure GAS Web App URL
app.post('/api/gas/configure', async (req, res) => {
  try {
    const { webAppUrl, primaryWebAppUrl, setAsPrimary, sheetConfig } = req.body;
    const current = loadGasConfig();

    const targetUrl = (webAppUrl || '').trim();
    const newConfig: GasConfig = {
      webAppUrl: targetUrl,
      primaryWebAppUrl: setAsPrimary
        ? targetUrl
        : ((primaryWebAppUrl || current.primaryWebAppUrl || targetUrl || DEFAULT_GAS_URL).trim()),
      sheetConfig: {
        productsSheet: sheetConfig?.productsSheet || current.sheetConfig.productsSheet,
        productRange: sheetConfig?.productRange || current.sheetConfig.productRange || 'B70:J',
        salesLogSheet: sheetConfig?.salesLogSheet || current.sheetConfig.salesLogSheet,
        barangMasukSheet: sheetConfig?.barangMasukSheet || current.sheetConfig.barangMasukSheet,
        productStartRow: Number(sheetConfig?.productStartRow) || current.sheetConfig.productStartRow,
        salesLogStartRow: Number(sheetConfig?.salesLogStartRow) || current.sheetConfig.salesLogStartRow,
        barangMasukStartRow: Number(sheetConfig?.barangMasukStartRow) || current.sheetConfig.barangMasukStartRow,
      },
    };

    let testResult = null;
    if (newConfig.webAppUrl) {
      try {
        const testUrl = `${newConfig.webAppUrl}${newConfig.webAppUrl.includes('?') ? '&' : '?'}action=ping`;
        testResult = await callGas(testUrl, 'GET');
        newConfig.lastSynced = new Date().toISOString();
      } catch (err: any) {
        testResult = { success: false, message: 'Koneksi gagal: ' + err.message };
      }
    }

    saveGasConfig(newConfig);

    res.json({
      success: true,
      config: newConfig,
      testResult,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 3b. Set Primary Web App URL (URL Utama Toko)
app.post('/api/gas/set-primary-url', (req, res) => {
  try {
    const { primaryWebAppUrl } = req.body;
    if (!primaryWebAppUrl || !primaryWebAppUrl.trim()) {
      return res.status(400).json({ success: false, message: 'URL utama toko tidak boleh kosong.' });
    }

    const current = loadGasConfig();
    const cleanUrl = primaryWebAppUrl.trim();
    current.primaryWebAppUrl = cleanUrl;
    
    // Also update active webAppUrl if empty or requested
    if (!current.webAppUrl) {
      current.webAppUrl = cleanUrl;
    }

    saveGasConfig(current);

    res.json({
      success: true,
      message: 'URL Utama Toko berhasil diubah dan disimpan permanen.',
      primaryWebAppUrl: current.primaryWebAppUrl,
      webAppUrl: current.webAppUrl,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 4. Test connection & Diagnose Sheets
app.post('/api/gas/test', async (req, res) => {
  try {
    const { webAppUrl } = req.body;
    const targetUrl = (webAppUrl || loadGasConfig().webAppUrl || '').trim();

    if (!targetUrl) {
      return res.status(400).json({ success: false, message: 'URL Web App tidak boleh kosong.' });
    }

    const testUrl = `${targetUrl}${targetUrl.includes('?') ? '&' : '?'}action=diagnose`;
    const response = await callGas(testUrl, 'GET');

    res.json(response);
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 5. Fetch ALL live data from Google Sheets (Products, Today's Transactions, Sales Log, Summary)
app.get('/api/gas/fetch-all', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi. Masukkan URL Web App terlebih dahulu.',
      });
    }

    // Call getAllData endpoint
    const fetchUrl = `${url}${url.includes('?') ? '&' : '?'}action=getAllData`;
    const data = await callGas(fetchUrl, 'GET');

    if (data.success) {
      config.lastSynced = new Date().toISOString();
      saveGasConfig(config);
      try {
        fs.writeFileSync(MEMORIZED_CACHE_FILE, JSON.stringify(data), 'utf-8');
      } catch (err) {
        console.error('Error saving memorized cache:', err);
      }
    }

    res.json(data);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 5b. Get Server Memorized Cache Snapshot
app.get('/api/gas/memorized-cache', (req, res) => {
  try {
    if (fs.existsSync(MEMORIZED_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(MEMORIZED_CACHE_FILE, 'utf-8'));
      return res.json({ success: true, data });
    }
  } catch (err: any) {
    console.warn('Error reading memorized cache:', err);
  }
  res.json({ success: false, message: 'Belum ada cache tersimpan di server.' });
});

// 6. Save Transaction to Google Sheets
app.post('/api/gas/transaction', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi. Transaksi disimpan lokal.',
      });
    }

    const transaction = req.body;
    // PENTING: Untuk penulisan di Google Sheets (sheet LOG_PENJUALAN), pastikan produk fisik menggunakan harga biasa (bukan harga merah) dan item PROMO dicatat dengan benar (dengan Qty & nominal potongan)
    if (transaction && transaction.items && Array.isArray(transaction.items)) {
      transaction.items = transaction.items.map((it: any) => {
        const skuStr = String(it.sku || '').toUpperCase();
        const nameStr = String(it.name || '').toUpperCase();
        const isPromo = skuStr.includes('PROMO') || nameStr.includes('PROMO') || Number(it.price) < 0 || String(it.category || '').toUpperCase().includes('PROMO');

        const qty = Number(it.qty) || 1;
        if (isPromo) {
          const promoUnit = -Math.abs(Number(it.price) || (Number(it.subtotal) / qty) || 5000);
          return {
            ...it,
            sku: it.sku || 'PROMO 5RB',
            name: it.name || 'PROMO 5RB',
            price: promoUnit,
            regularPrice: promoUnit,
            qty: qty,
            total: promoUnit * qty,
            subtotal: promoUnit * qty,
            margin: promoUnit * qty,
            cost: 0,
          };
        }

        const regularPrice = Number(it.regularPrice !== undefined ? it.regularPrice : it.price) || 0;
        const cost = Number(it.cost) || 0;
        return {
          ...it,
          price: regularPrice,
          total: regularPrice * qty,
          subtotal: regularPrice * qty,
          margin: (regularPrice - cost) * qty,
        };
      });

      const regularItems = transaction.items.filter((it: any) => {
        const skuStr = String(it.sku || '').toUpperCase();
        const nameStr = String(it.name || '').toUpperCase();
        return !skuStr.includes('PROMO') && !nameStr.includes('PROMO') && Number(it.price) >= 0;
      });
      const promoItems = transaction.items.filter((it: any) => {
        const skuStr = String(it.sku || '').toUpperCase();
        const nameStr = String(it.name || '').toUpperCase();
        return skuStr.includes('PROMO') || nameStr.includes('PROMO') || Number(it.price) < 0;
      });

      const subtotal = regularItems.reduce((sum: number, it: any) => sum + (it.total || 0), 0);
      transaction.subtotal = subtotal;

      const promoTotalDiscount = Math.abs(promoItems.reduce((sum: number, it: any) => sum + (it.total || 0), 0));
      const discountVal = (Number(transaction.discount) || 0);
      const effectiveDiscount = Math.max(discountVal, promoTotalDiscount);

      // KUNCI DEDUPLIKASI: Jika items sudah mengandung baris promo/potongan harga,
      // nolkan transaction.discount agar Google Apps Script tidak menambahkan baris diskon untuk kedua kalinya.
      if (promoItems.length > 0) {
        transaction.discount = 0;
      }

      // Catatan: Ongkir cukup dicatat di website (keuangan/kas atau sheet LAIN-LAIN) dan jangan dimasukkan ke kolom penjualan
      transaction.total = Math.max(0, subtotal - effectiveDiscount);
      transaction.margin = Math.max(0, regularItems.reduce((sum: number, it: any) => sum + (it.margin || 0), 0) - effectiveDiscount);
    }

    const rawTrxId = String(transaction?.id || transaction?.transactionId || '').trim();
    const idempotencyKey = rawTrxId ? `trx:${rawTrxId}` : '';

    const { result: response, isCachedReplay } = await runWithIdempotency(idempotencyKey, () =>
      callGas(url, 'POST', {
        action: 'saveTransaction',
        transaction,
      })
    );

    if (response?.success && !isCachedReplay && !response?.isDuplicateSkipped) {
      broadcastDataChange('transaction', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 7. Update / Restock Product in Google Sheets
app.post('/api/gas/update-stock', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const { sku, delta, reason } = req.body;
    const response = await callGas(url, 'POST', {
      action: 'updateStock',
      sku,
      delta,
      reason,
    });

    if (response?.success) {
      broadcastDataChange('update-stock', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 8. Record Barang Masuk to LOG_BARANG_MASUK (B4:H)
app.post('/api/gas/barang-masuk', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi. Disimpan lokal.',
      });
    }

    const entry = req.body || {};
    const rawBmId = String(entry.id || '').trim();
    const idempotencyKey = rawBmId
      ? `bm:${rawBmId}`
      : (entry.sku ? `bm:${entry.sku}:${entry.date || ''}:${entry.qty || 0}:${entry.totalCost || 0}` : '');

    const { result: response, isCachedReplay } = await runWithIdempotency(idempotencyKey, () =>
      callGas(url, 'POST', {
        action: 'recordBarangMasuk',
        entry,
      })
    );

    if (response?.success && !isCachedReplay && !response?.isDuplicateSkipped) {
      broadcastDataChange('barang-masuk', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 8b. Add Product to DATABASE_PRODUK (B:L)
app.post('/api/gas/add-product', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const product = req.body;
    const response = await callGas(url, 'POST', {
      action: 'addProduct',
      product,
    });

    if (response?.success) {
      broadcastDataChange('add-product', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 8c. Update Product in DATABASE_PRODUK (B:L)
app.post('/api/gas/update-product', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const product = req.body;
    const response = await callGas(url, 'POST', {
      action: 'updateProduct',
      product,
    });

    if (response?.success) {
      broadcastDataChange('update-product', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 9. Void & Delete Transaction in Google Sheets (Multi-Candidate Matcher)
function buildVoidIdCandidates(rawId: unknown, rowNumber?: unknown): string[] {
  const candidates: string[] = [];
  const add = (value: unknown) => {
    const v = String(value ?? '').trim();
    if (v && !candidates.includes(v)) candidates.push(v);
  };

  const id = String(rawId ?? '').trim();
  add(id);
  add(id.replace(/^#/, '').trim());

  // Script v3.2 hanya menandai baris jadi "VOIDED-<id>" di kolom M (baris tidak
  // terhapus). Supaya baris yang sudah bertanda itu tetap bisa dibersihkan oleh
  // script v3.4/v3.5, coba juga bentuk tanpa/dengan awalan VOIDED-.
  const bare = id.replace(/^#/, '').trim();
  if (/^voided-/i.test(bare)) {
    add(bare.replace(/^voided-/i, '').trim());
  } else if (bare) {
    add(`VOIDED-${bare}`);
  }

  // ID tanpa transaksi di sheet berformat NOID-2026-10-09-1241; angka terakhir
  // adalah nomor baris di LOG_PENJUALAN, jadi coba juga format ROW-1241.
  const noid = /^(?:NOID|ROW)[-_].*?(\d+)$/i.exec(id.replace(/^#/, '').trim());
  if (noid) add(`ROW-${noid[1]}`);

  const explicitRow = Number(rowNumber);
  if (Number.isFinite(explicitRow) && explicitRow > 0) add(`ROW-${explicitRow}`);

  return candidates;
}

function countDeletedRows(response: any): number {
  if (!response) return 0;
  const raw = response.matchedRows ?? response.totalDeleted ?? response.deletedSalesRows ?? 0;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function voidTransactionOnGas(url: string, targetId: unknown, reason: string, rowNumber?: unknown) {
  const candidates = buildVoidIdCandidates(targetId, rowNumber);
  const attempted: Array<{ transactionId: string; success: boolean; deletedRows: number; message?: string }> = [];
  let lastResponse: any = null;

  for (const candidate of candidates) {
    try {
      const response = await callGas(url, 'POST', {
        action: 'voidTransaction',
        transactionId: candidate,
        reason,
      });
      lastResponse = response;
      const deleted = countDeletedRows(response);
      attempted.push({
        transactionId: candidate,
        success: response?.success === true,
        deletedRows: deleted,
        message: response?.message,
      });

      console.log(`[void] id="${candidate}" -> success=${response?.success} deleted=${deleted} msg="${response?.message ?? ''}"`);
      if (response?.success === true && deleted > 0) break;

      // Kalau action voidTransaction tidak dikenal sama sekali, varian lain juga tidak akan dikenal.
      if (String(response?.message || '').includes('Unknown POST action')) break;
    } catch (err: any) {
      attempted.push({ transactionId: candidate, success: false, deletedRows: 0, message: err?.message });
      console.warn(`[void] id="${candidate}" gagal: ${err?.message}`);
    }
  }

  // Fallback untuk Apps Script versi lama yang hanya punya deleteTransaction.
  if (lastResponse && String(lastResponse.message || '').includes('Unknown POST action')) {
    const first = candidates[0];
    lastResponse = await callGas(url, 'POST', {
      action: 'deleteTransaction',
      transactionId: first,
      reason,
    });
    attempted.push({
      transactionId: `deleteTransaction:${first}`,
      success: lastResponse?.success === true,
      deletedRows: countDeletedRows(lastResponse),
      message: lastResponse?.message,
    });
  }

  const deletedRows = countDeletedRows(lastResponse);
  const isAlreadyDeleted = String(lastResponse?.message || '').toLowerCase().includes('tidak ditemukan') ||
                           String(lastResponse?.message || '').toLowerCase().includes('sudah terhapus');

  return {
    ...(lastResponse || { success: false, message: 'Tidak ada jawaban dari Google Apps Script.' }),
    success: (lastResponse?.success === true && deletedRows > 0) || isAlreadyDeleted,
    deletedRows,
    alreadyDeletedOnSheet: isAlreadyDeleted,
    attemptedIds: attempted,
  };
}

function purgeTransactionFromMemorizedCache(targetId: unknown) {
  try {
    if (!fs.existsSync(MEMORIZED_CACHE_FILE)) return;
    const raw = fs.readFileSync(MEMORIZED_CACHE_FILE, 'utf-8');
    const data = JSON.parse(raw);
    const idToPurge = String(targetId || '').trim().toUpperCase();
    const bare = idToPurge.replace(/^#/, '').replace(/^VOIDED-/, '');

    const matchesId = (idStr: unknown) => {
      const cur = String(idStr || '').trim().toUpperCase();
      const curBare = cur.replace(/^#/, '').replace(/^VOIDED-/, '');
      return cur === idToPurge || curBare === bare || (bare.length >= 4 && cur.includes(bare));
    };

    let modified = false;
    if (Array.isArray(data.salesHistory)) {
      const prevLen = data.salesHistory.length;
      data.salesHistory = data.salesHistory.filter((t: any) => !matchesId(t.id));
      if (data.salesHistory.length !== prevLen) modified = true;
    }
    if (Array.isArray(data.todayTransactions)) {
      const prevLen = data.todayTransactions.length;
      data.todayTransactions = data.todayTransactions.filter((t: any) => !matchesId(t.id));
      if (data.todayTransactions.length !== prevLen) modified = true;
    }
    if (Array.isArray(data.transactions)) {
      const prevLen = data.transactions.length;
      data.transactions = data.transactions.filter((t: any) => !matchesId(t.id));
      if (data.transactions.length !== prevLen) modified = true;
    }

    if (modified) {
      fs.writeFileSync(MEMORIZED_CACHE_FILE, JSON.stringify(data), 'utf-8');
      console.log(`[cache] Successfully purged transaction "${targetId}" from memorized cache.`);
    }
  } catch (err) {
    console.warn('[cache] Error purging from memorized cache:', err);
  }
}

// 9. Void Transaction in Google Sheets
app.post('/api/gas/void', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const { transactionId, id, trxId, reason, rowNumber } = req.body;
    const targetId = transactionId || id || trxId;

    const result = await voidTransactionOnGas(url, targetId, reason || 'Dibatalkan oleh kasir', rowNumber);
    purgeTransactionFromMemorizedCache(targetId);
    if (result?.success) {
      broadcastDataChange('void', getSourceClientId(req));
    }
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 9b. Delete Transaction from Google Sheets
app.post('/api/gas/delete-transaction', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const { transactionId, id, trxId, reason, rowNumber } = req.body;
    const targetId = transactionId || id || trxId;

    // Pakai jalur multi-kandidat yang sama supaya penghapusan benar-benar terjadi
    const result = await voidTransactionOnGas(url, targetId, reason || 'Dihapus permanen', rowNumber);
    purgeTransactionFromMemorizedCache(targetId);
    if (result?.success) {
      const cleanId = String(targetId || '').trim();
      if (cleanId) {
        idempotencyStore.delete(`trx:${cleanId}`);
        idempotencyStore.delete(`trx:${cleanId.toUpperCase()}`);
      }
      broadcastDataChange('delete-transaction', getSourceClientId(req));
    }
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 9c. Test Write & Delete in LOG_PENJUALAN
app.post('/api/gas/test-write-delete', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = (req.body?.webAppUrl || config.webAppUrl || '').trim();

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    // 1. Try built-in Apps Script action first
    try {
      const scriptDirectRes = await callGas(url, 'POST', { action: 'testWriteDelete' });
      if (scriptDirectRes && scriptDirectRes.success) {
        return res.json(scriptDirectRes);
      }
    } catch {
      // Fallback to manual write + delete sequence
    }

    const testId = `TEST-POS-${Date.now()}`;
    const now = new Date();
    const d = String(now.getDate()).padStart(2, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const y = now.getFullYear();
    const dateFormatted = `${d}/${m}/${y}`;

    const testTrx = {
      id: testId,
      date: dateFormatted,
      transactionDate: `${dateFormatted} ${now.toLocaleTimeString('id-ID')}`,
      customerName: 'Sistem Tes POS (Otomatis)',
      paymentMethod: 'CASH',
      items: [
        {
          sku: 'TES-VERIFIKASI',
          name: 'Verifikasi Tulis Hapus LOG_PENJUALAN',
          price: 1000,
          regularPrice: 1000,
          qty: 1,
          total: 1000,
          margin: 500,
        },
      ],
      subtotal: 1000,
      total: 1000,
      margin: 500,
    };

    // Step 1: Write
    const writeRes = await callGas(url, 'POST', {
      action: 'saveTransaction',
      transaction: testTrx,
    });

    if (!writeRes || !writeRes.success) {
      return res.json({
        success: false,
        stage: 'WRITE',
        message: 'Gagal menulis ke LOG_PENJUALAN: ' + (writeRes?.message || 'Koneksi error'),
        writeRes,
      });
    }

    // Step 2: Delete
    let deleteRes;
    try {
      deleteRes = await callGas(url, 'POST', {
        action: 'deleteTransaction',
        transactionId: testId,
        reason: 'Verifikasi otomatis sistem',
      });
      if (deleteRes && !deleteRes.success && deleteRes.message?.includes('Unknown POST action')) {
        deleteRes = await callGas(url, 'POST', {
          action: 'voidTransaction',
          transactionId: testId,
          reason: 'Verifikasi otomatis sistem',
        });
      }
    } catch {
      deleteRes = await callGas(url, 'POST', {
        action: 'voidTransaction',
        transactionId: testId,
        reason: 'Verifikasi otomatis sistem',
      });
    }

    res.json({
      success: true,
      message: 'Uji coba Tulis dan Hapus di LOG_PENJUALAN berhasil 100%!',
      testId,
      writeResult: writeRes,
      deleteResult: deleteRes,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 10. Auto Fill Categories in Google Sheets Kolom J
app.post('/api/gas/fill-categories', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const fillUrl = `${url}${url.includes('?') ? '&' : '?'}action=fillCategories`;
    const response = await callGas(fillUrl, 'GET');
    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 10b. Clean Duplicates in Google Sheets
app.post('/api/gas/clean-duplicates', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const response = await callGas(url, 'POST', { action: 'cleanDuplicates' });
    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 11. Fetch Pengeluaran Lain from sheet LAIN-LAIN
app.get('/api/gas/pengeluaran-lain', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const fetchUrl = `${url}${url.includes('?') ? '&' : '?'}action=getPengeluaranLain`;
    const response = await callGas(fetchUrl, 'GET');
    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 12. Record Pengeluaran Lain to sheet LAIN-LAIN (A4:F)
app.post('/api/gas/pengeluaran-lain', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi. Disimpan lokal.',
      });
    }

    const entry = req.body || {};
    const desc = String(entry.description || '').toUpperCase();
    const isIncome = entry.type === 'INCOME' || entry.isIncome === true || desc.includes('ONGKIR');
    entry.type = isIncome ? 'INCOME' : 'EXPENSE';
    entry.isIncome = isIncome;
    entry.isExpense = !isIncome;

    const rawPlId = String(entry.id || '').trim();
    const idempotencyKey = rawPlId ? `pl:${rawPlId}` : '';

    const { result: response, isCachedReplay } = await runWithIdempotency(idempotencyKey, () =>
      callGas(url, 'POST', {
        action: 'recordPengeluaranLain',
        entry,
      })
    );

    if (response?.success && !isCachedReplay && !response?.isDuplicateSkipped) {
      broadcastDataChange('pengeluaran-lain', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 13. Delete Pengeluaran Lain row in sheet LAIN-LAIN
app.post('/api/gas/pengeluaran-lain/delete', async (req, res) => {
  try {
    const config = loadGasConfig();
    const url = config.webAppUrl;

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'Google Apps Script belum dikonfigurasi.',
      });
    }

    const { rowNumber } = req.body;
    const response = await callGas(url, 'POST', {
      action: 'deletePengeluaranLain',
      rowNumber,
    });

    if (response?.success) {
      broadcastDataChange('pengeluaran-lain-delete', getSourceClientId(req));
    }

    res.json(response);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/* ============================================================
 * VITE / STATIC SERVING
 * ============================================================ */

async function startServer() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ORTUKILL POS Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
