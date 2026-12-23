import { PaymentMethod, Product } from '../types';

export interface ParsedOrderItem {
  rawName: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  matchedProductId: string | null;
  matchedSku: string | null;
  matchedName: string | null;
  matchConfidence: 'EXACT' | 'HIGH' | 'MEDIUM' | 'NONE';
}

export interface ParsedWhatsAppOrder {
  trxId?: string;
  customerName?: string;
  paymentMethod: PaymentMethod;
  rawPaymentMethod?: string;
  items: ParsedOrderItem[];
  parsedSubtotal?: number;
  discount: number;
  shippingFee: number;
  shippingLabel?: string;
  parsedTotal?: number;
  eta?: string;
  mapsUrl?: string;
  address?: string;
  notes?: string;
  rawText: string;
}

/**
 * Normalizes invisible spaces (NBSP, narrow NBSP, zero-width chars) and line endings.
 */
function normalizeText(input: string): string {
  return String(input || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '');
}

/**
 * Strips WhatsApp formatting characters (*, _, ~) around text.
 */
function stripFormatting(input: string): string {
  return String(input || '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts Indonesian Rupiah integer value from text such as "Rp 94.000", "94.000", "Rp94000".
 */
function parseRupiahNumber(raw: string): number {
  const cleaned = normalizeText(raw).replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return 0;

  // Handle "94.000,00" or "94,000.00"
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (lastComma > lastDot && cleaned.length - lastComma <= 3) {
    normalized = cleaned.slice(0, lastComma).replace(/[.,]/g, '');
  } else if (lastDot > lastComma && cleaned.length - lastDot <= 3 && cleaned.includes(',')) {
    normalized = cleaned.slice(0, lastDot).replace(/[.,]/g, '');
  } else {
    normalized = cleaned.replace(/[.,]/g, '');
  }

  const num = parseInt(normalized, 10);
  return Number.isFinite(num) ? Math.max(0, num) : 0;
}

function normalizeMatchKey(text: string): string {
  return stripFormatting(text)
    .toLowerCase()
    .replace(/(\d)\s*(ml|l|cl|gr|g|kg|oz)\b/gi, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compactKey(text: string): string {
  return normalizeMatchKey(text).replace(/\s+/g, '');
}

/**
 * Matches a parsed product name against the store's live product catalog.
 */
export function matchProductFromCatalog(
  rawName: string,
  products: Product[]
): { product: Product | null; confidence: ParsedOrderItem['matchConfidence'] } {
  const validProducts = (products || []).filter((p) => {
    const skuUpper = String(p.sku || '').toUpperCase();
    const catUpper = String(p.category || '').toUpperCase();
    return !skuUpper.includes('PROMO') && catUpper !== 'PROMO' && catUpper !== 'DAFTAR PROMO';
  });

  if (!rawName || validProducts.length === 0) {
    return { product: null, confidence: 'NONE' };
  }

  const cleanNorm = normalizeMatchKey(rawName);
  const cleanCompact = compactKey(rawName);
  const rawTokens = cleanNorm.split(' ').filter((t) => t.length > 0);

  // 1. Exact SKU or exact normalized name / compact name
  for (const p of validProducts) {
    if (compactKey(p.sku) === cleanCompact && cleanCompact.length >= 2) {
      return { product: p, confidence: 'EXACT' };
    }
    const pNorm = normalizeMatchKey(p.name);
    const pCompact = compactKey(p.name);
    if (pNorm === cleanNorm || pCompact === cleanCompact) {
      return { product: p, confidence: 'EXACT' };
    }
  }

  // 2. Substring & token overlap scoring
  let bestProduct: Product | null = null;
  let bestScore = 0;

  for (const p of validProducts) {
    const pNorm = normalizeMatchKey(p.name);
    const pCompact = compactKey(p.name);
    const pTokens = pNorm.split(' ').filter((t) => t.length > 0);

    let score = 0;

    if (pCompact && cleanCompact) {
      if (pCompact.includes(cleanCompact) || cleanCompact.includes(pCompact)) {
        const minLen = Math.min(pCompact.length, cleanCompact.length);
        const maxLen = Math.max(pCompact.length, cleanCompact.length);
        score = Math.max(score, 0.72 + 0.23 * (minLen / Math.max(1, maxLen)));
      }
    }

    if (rawTokens.length > 0 && pTokens.length > 0) {
      const pSet = new Set(pTokens);
      let matched = 0;
      for (const token of rawTokens) {
        if (pSet.has(token)) {
          matched += 1;
        } else if (token.length >= 3 && pTokens.some((pt) => pt.includes(token) || token.includes(pt))) {
          matched += 0.75;
        }
      }
      const recall = matched / rawTokens.length;
      const precision = matched / pTokens.length;
      const f1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;
      const tokenScore = 0.65 * recall + 0.35 * f1;
      if (tokenScore > score) {
        score = tokenScore;
      }
    }

    // Bonus if volume tokens (e.g. 620ml, 330ml, 500ml) match
    const rawVol = rawTokens.filter((t) => /^\d+(ml|l|cl)$/.test(t));
    const pVol = pTokens.filter((t) => /^\d+(ml|l|cl)$/.test(t));
    if (rawVol.length > 0 && pVol.length > 0) {
      const sameVol = rawVol.some((v) => pVol.includes(v));
      if (sameVol) {
        score += 0.08;
      } else {
        score -= 0.18;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestProduct = p;
    }
  }

  if (bestProduct && bestScore >= 0.78) {
    return { product: bestProduct, confidence: 'HIGH' };
  }
  if (bestProduct && bestScore >= 0.5) {
    return { product: bestProduct, confidence: 'MEDIUM' };
  }
  return { product: null, confidence: 'NONE' };
}

function normalizePaymentMethod(raw: string): PaymentMethod {
  const upper = stripFormatting(raw).toUpperCase();
  if (/QRIS|GOPAY|OVO|DANA|SHOPEE|LINKAJA/.test(upper)) return 'QRIS';
  if (/TRANSFER|TF|BCA|BRI|MANDIRI|BNI|BSI|CIMB|JAGO|BANK|SEABANK/.test(upper)) return 'TRANSFER';
  return 'CASH';
}

function extractFieldValue(line: string, labelPattern: RegExp): string | null {
  const stripped = stripFormatting(line);
  const match = stripped.match(labelPattern);
  if (!match) return null;
  return stripFormatting(match[1] || '');
}

/**
 * Parses an order item line inside DAFTAR PESANAN section.
 * Supports patterns such as:
 * - "1. *PROST LAGER 620 ml* (2x) = Rp 94.000"
 * - "• PROST LAGER 620 ml (x2) = Rp 94.000"
 * - "- PROST LAGER 620 ml x 2 = Rp 94.000"
 * - "2x PROST LAGER 620 ml = Rp 94.000"
 */
function parseItemLine(line: string): Omit<ParsedOrderItem, 'matchedProductId' | 'matchedSku' | 'matchedName' | 'matchConfidence'> | null {
  const clean = stripFormatting(line);
  if (!clean) return null;

  // Skip separator or header lines
  if (/^[-=_*.\s]{3,}$/.test(clean)) return null;
  if (/^(subtotal|ongkir|ongkos|total|estimasi|alamat|catatan|titik|mohon|metode|nama|no\.?\s*transaksi|diskon|potongan|promo)/i.test(clean)) {
    return null;
  }

  // Pattern A: "1. NAME (2x) = Rp 94.000" or "1. NAME (x2) = Rp 94.000" or "1. NAME (2 btl) = Rp 94.000"
  const patParen = clean.match(
    /^(?:\d+[.)]\s*|[-•*]\s*)?(.+?)\s*\(\s*(?:x\s*(\d+)|(\d+)\s*(?:x|pcs|btl|botol|unit|item)?)\s*\)\s*(?:=|:|-)\s*(?:rp\.?\s*)?([\d.,]+)/i
  );
  if (patParen) {
    const rawName = patParen[1].trim();
    const qty = Math.max(1, parseInt(patParen[2] || patParen[3] || '1', 10));
    const lineTotal = parseRupiahNumber(patParen[4]);
    if (rawName && lineTotal >= 0) {
      return {
        rawName,
        qty,
        lineTotal,
        unitPrice: qty > 0 ? Math.round(lineTotal / qty) : lineTotal,
      };
    }
  }

  // Pattern B: "1. NAME 2x = Rp 94.000" or "1. NAME x2 = Rp 94.000"
  const patInline = clean.match(
    /^(?:\d+[.)]\s*|[-•*]\s*)?(.+?)\s+(?:x\s*(\d+)|(\d+)\s*x)\s*(?:=|:|-)\s*(?:rp\.?\s*)?([\d.,]+)/i
  );
  if (patInline) {
    const rawName = patInline[1].trim();
    const qty = Math.max(1, parseInt(patInline[2] || patInline[3] || '1', 10));
    const lineTotal = parseRupiahNumber(patInline[4]);
    if (rawName && lineTotal >= 0) {
      return {
        rawName,
        qty,
        lineTotal,
        unitPrice: qty > 0 ? Math.round(lineTotal / qty) : lineTotal,
      };
    }
  }

  // Pattern C: "2x NAME = Rp 94.000"
  const patPrefixQty = clean.match(
    /^(?:\d+[.)]\s*|[-•*]\s*)?(?:(\d+)\s*x|x\s*(\d+))\s+(.+?)\s*(?:=|:|-)\s*(?:rp\.?\s*)?([\d.,]+)/i
  );
  if (patPrefixQty) {
    const qty = Math.max(1, parseInt(patPrefixQty[1] || patPrefixQty[2] || '1', 10));
    const rawName = patPrefixQty[3].trim();
    const lineTotal = parseRupiahNumber(patPrefixQty[4]);
    if (rawName && lineTotal >= 0) {
      return {
        rawName,
        qty,
        lineTotal,
        unitPrice: qty > 0 ? Math.round(lineTotal / qty) : lineTotal,
      };
    }
  }

  // Pattern D: "1. NAME (2x)" without price on the line
  const patNoPrice = clean.match(
    /^(?:\d+[.)]\s*|[-•*]\s*)(.+?)\s*\(\s*(?:x\s*(\d+)|(\d+)\s*(?:x|pcs|btl|botol|unit|item)?)\s*\)\s*$/i
  );
  if (patNoPrice) {
    const rawName = patNoPrice[1].trim();
    const qty = Math.max(1, parseInt(patNoPrice[2] || patNoPrice[3] || '1', 10));
    if (rawName) {
      return { rawName, qty, lineTotal: 0, unitPrice: 0 };
    }
  }

  return null;
}

/**
 * Parses a full WhatsApp order message text into a structured order ready for POS cart or direct receipt.
 */
export function parseWhatsAppOrder(rawText: string, products: Product[] = []): ParsedWhatsAppOrder {
  const normalized = normalizeText(rawText);
  const lines = normalized.split('\n').map((l) => l.trim());

  let trxId: string | undefined;
  let customerName: string | undefined;
  let rawPaymentMethod: string | undefined;
  let paymentMethod: PaymentMethod = 'CASH';
  let parsedSubtotal: number | undefined;
  let discount = 0;
  let shippingFee = 0;
  let shippingLabel: string | undefined;
  let parsedTotal: number | undefined;
  let eta: string | undefined;
  let mapsUrl: string | undefined;
  let address: string | undefined;
  let notes: string | undefined;

  const items: ParsedOrderItem[] = [];
  let inItemsSection = false;
  let expectMapsUrlNextLine = false;

  for (const line of lines) {
    if (!line) continue;
    const stripped = stripFormatting(line);

    // Maps URL anywhere
    const urlMatch = line.match(/https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.com)[^\s]*/i);
    if (urlMatch) {
      mapsUrl = urlMatch[0].trim();
      expectMapsUrlNextLine = false;
      continue;
    }

    if (expectMapsUrlNextLine && /^https?:\/\//i.test(line)) {
      mapsUrl = line.trim();
      expectMapsUrlNextLine = false;
      continue;
    }

    // Section transitions
    if (/daftar\s*pesanan|list\s*pesanan|detail\s*pesanan|rincian\s*pesanan/i.test(stripped)) {
      inItemsSection = true;
      continue;
    }

    if (/^[-=_]{4,}$/.test(stripped)) {
      if (inItemsSection && items.length > 0) {
        inItemsSection = false;
      }
      continue;
    }

    if (/titik\s*maps/i.test(stripped)) {
      inItemsSection = false;
      expectMapsUrlNextLine = true;
      const inlineUrl = stripped.match(/https?:\/\/[^\s]+/i);
      if (inlineUrl) {
        mapsUrl = inlineUrl[0];
        expectMapsUrlNextLine = false;
      }
      continue;
    }

    // Key-value fields
    const trxVal = extractFieldValue(line, /no\.?\s*(?:transaksi|nota|order|pesanan)\s*:\s*(.+)/i);
    if (trxVal) {
      trxId = trxVal.trim();
      continue;
    }

    const custVal = extractFieldValue(line, /(?:nama\s*pemesan|nama\s*pelanggan|pelanggan|customer|pemesan)\s*:\s*(.+)/i);
    if (custVal) {
      if (custVal !== '-') customerName = custVal.trim();
      continue;
    }

    const payVal = extractFieldValue(line, /(?:metode\s*(?:bayar|pembayaran)|pembayaran|metode)\s*:\s*(.+)/i);
    if (payVal) {
      rawPaymentMethod = payVal.trim();
      paymentMethod = normalizePaymentMethod(payVal);
      continue;
    }

    const subVal = extractFieldValue(line, /subtotal(?:\s*harga)?\s*:\s*(.+)/i);
    if (subVal) {
      inItemsSection = false;
      parsedSubtotal = parseRupiahNumber(subVal);
      continue;
    }

    const discVal = extractFieldValue(line, /(?:diskon|potongan(?:\s*promo)?|promo)\s*:\s*(.+)/i);
    if (discVal) {
      inItemsSection = false;
      const d = parseRupiahNumber(discVal);
      if (d > 0) discount = d;
      continue;
    }

    const ongkirVal = extractFieldValue(line, /(?:ongkir|ongkos\s*kirim|biaya\s*kirim)\s*:\s*(.+)/i);
    if (ongkirVal) {
      inItemsSection = false;
      shippingLabel = ongkirVal.trim();
      if (/gratis|free|rp\.?\s*0\b/i.test(ongkirVal)) {
        shippingFee = 0;
      } else {
        // Prefer an explicit Rp amount so numbers like "(1.3 km)" or "10 km" aren't mistaken for fee
        const rpMatch = ongkirVal.match(/rp\.?\s*([\d.,]+)/i);
        shippingFee = rpMatch ? parseRupiahNumber(rpMatch[1]) : 0;
      }
      continue;
    }

    const etaVal = extractFieldValue(line, /estimasi(?:\s*tempuh)?\s*:\s*(.+)/i);
    if (etaVal) {
      inItemsSection = false;
      eta = etaVal.trim();
      continue;
    }

    const totalVal = extractFieldValue(line, /total(?:\s*(?:bayar|akhir|tagihan|harga))?\s*:\s*(.+)/i);
    if (totalVal) {
      inItemsSection = false;
      parsedTotal = parseRupiahNumber(totalVal);
      continue;
    }

    const addrVal = extractFieldValue(line, /(?:alamat\s*\/?\s*patokan|alamat|patokan|lokasi)\s*:\s*(.+)/i);
    if (addrVal) {
      inItemsSection = false;
      if (addrVal !== '-') address = addrVal.trim();
      continue;
    }

    const noteVal = extractFieldValue(line, /catatan\s*:\s*(.+)/i);
    if (noteVal) {
      inItemsSection = false;
      if (noteVal !== '-') notes = noteVal.trim();
      continue;
    }

    // Attempt item parsing (inside DAFTAR PESANAN section or lines that clearly look like order items)
    if (inItemsSection || /^\d+[.)]\s+/.test(stripped)) {
      const parsedItem = parseItemLine(line);
      if (parsedItem) {
        const matched = matchProductFromCatalog(parsedItem.rawName, products);
        const fallbackUnitPrice = matched.product
          ? (matched.product.redPrice && matched.product.redPrice > 0 ? matched.product.redPrice : matched.product.price)
          : 0;
        const unitPrice = parsedItem.unitPrice > 0 ? parsedItem.unitPrice : fallbackUnitPrice;
        const lineTotal = parsedItem.lineTotal > 0 ? parsedItem.lineTotal : unitPrice * parsedItem.qty;

        items.push({
          ...parsedItem,
          unitPrice,
          lineTotal,
          matchedProductId: matched.product?.id ?? null,
          matchedSku: matched.product?.sku ?? null,
          matchedName: matched.product?.name ?? null,
          matchConfidence: matched.confidence,
        });
      }
    }
  }

  // Fallback: extract TRX-XXXXXX anywhere if not matched via label
  if (!trxId) {
    const trxFallback = normalized.match(/\b(TRX[-_A-Z0-9]{4,})\b/i);
    if (trxFallback) trxId = trxFallback[1].toUpperCase();
  }

  return {
    trxId,
    customerName,
    paymentMethod,
    rawPaymentMethod,
    items,
    parsedSubtotal,
    discount,
    shippingFee,
    shippingLabel,
    parsedTotal,
    eta,
    mapsUrl,
    address,
    notes,
    rawText,
  };
}

/**
 * Formats a concise human-readable note combining address and order notes for receipt storage.
 */
export function buildOrderNotesSummary(order: Pick<ParsedWhatsAppOrder, 'address' | 'notes'>): string | undefined {
  const parts: string[] = [];
  if (order.address && order.address !== '-') parts.push(order.address);
  if (order.notes && order.notes !== '-') parts.push(`Catatan: ${order.notes}`);
  return parts.length > 0 ? parts.join(' | ') : undefined;
}
