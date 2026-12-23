import { TransactionReceipt, TransactionItem } from '../types';

export interface SavedCustomerMeta {
  key: string; // normalized lowercase name
  name: string;
  phone?: string;
  address?: string;
  mapsUrl?: string;
  notes?: string;
  updatedAt: number;
}

export interface CustomerSummary {
  key: string;
  name: string;
  phone?: string;
  address?: string;
  mapsUrl?: string;
  notes?: string;
  orderCount: number;
  totalSpent: number;
  lastOrderDate?: string;
  lastOrderEpoch: number;
  lastPaymentMethod?: string;
  lastItems: TransactionItem[];
}

const STORAGE_KEY = 'ortukill_customers_meta_v1';

export function normalizeCustomerKey(name: string): string {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export class CustomerBookService {
  static getSavedMetaMap(): Record<string, SavedCustomerMeta> {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  static saveMeta(input: {
    name: string;
    phone?: string;
    address?: string;
    mapsUrl?: string;
    notes?: string;
  }): SavedCustomerMeta | null {
    const cleanName = String(input.name || '').trim();
    const key = normalizeCustomerKey(cleanName);
    if (!key) return null;

    const map = this.getSavedMetaMap();
    const entry: SavedCustomerMeta = {
      key,
      name: cleanName,
      phone: input.phone?.trim() || undefined,
      address: input.address?.trim() || undefined,
      mapsUrl: input.mapsUrl?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      updatedAt: Date.now(),
    };
    map[key] = entry;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch (err) {
      console.warn('Gagal menyimpan buku pelanggan:', err);
    }
    return entry;
  }

  /**
   * Automatically stores delivery address and Google Maps URL from a WA order
   * without overwriting existing phone/notes/address when the new input is empty.
   */
  static upsertFromOrder(input: {
    name?: string;
    address?: string;
    mapsUrl?: string;
    notes?: string;
  }): SavedCustomerMeta | null {
    const cleanName = String(input.name || '').trim();
    if (!cleanName) return null;
    const lower = cleanName.toLowerCase();
    if (lower === 'umum' || lower === 'pelanggan umum' || lower === '-') return null;

    const cleanAddress = input.address?.trim() || undefined;
    const cleanMapsUrl = input.mapsUrl?.trim() || undefined;
    if (!cleanAddress && !cleanMapsUrl) return null;

    const key = normalizeCustomerKey(cleanName);
    const existing = this.getSavedMetaMap()[key];

    return this.saveMeta({
      name: existing?.name || cleanName,
      phone: existing?.phone,
      address: cleanAddress || existing?.address,
      mapsUrl: cleanMapsUrl || existing?.mapsUrl,
      notes: existing?.notes || (input.notes?.trim() || undefined),
    });
  }

  static removeMeta(nameOrKey: string): void {
    const key = normalizeCustomerKey(nameOrKey);
    const map = this.getSavedMetaMap();
    if (key in map) {
      delete map[key];
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
      } catch {
        // ignore
      }
    }
  }

  static buildCustomerDirectory(transactions: TransactionReceipt[]): CustomerSummary[] {
    const metaMap = this.getSavedMetaMap();
    const map = new Map<string, CustomerSummary>();

    // Seed saved customers first
    Object.values(metaMap).forEach((meta) => {
      map.set(meta.key, {
        key: meta.key,
        name: meta.name,
        phone: meta.phone,
        address: meta.address,
        mapsUrl: meta.mapsUrl,
        notes: meta.notes,
        orderCount: 0,
        totalSpent: 0,
        lastOrderEpoch: 0,
        lastItems: [],
      });
    });

    // Aggregate real completed transactions (no mock data)
    transactions.forEach((trx) => {
      if (trx.status === 'VOIDED') return;
      const rawName = String(trx.customerName || '').trim();
      if (!rawName) return;
      const lower = rawName.toLowerCase();
      if (lower === 'umum' || lower === 'pelanggan umum' || lower === '-') return;

      const key = normalizeCustomerKey(rawName);
      const existing = map.get(key) || {
        key,
        name: rawName,
        phone: metaMap[key]?.phone,
        address: metaMap[key]?.address,
        mapsUrl: metaMap[key]?.mapsUrl,
        notes: metaMap[key]?.notes,
        orderCount: 0,
        totalSpent: 0,
        lastOrderEpoch: 0,
        lastItems: [],
      };

      existing.orderCount += 1;
      existing.totalSpent += Number(trx.total) || 0;

      const epoch = Number(trx.createdAt) || 0;
      if (epoch >= existing.lastOrderEpoch) {
        existing.lastOrderEpoch = epoch;
        existing.lastOrderDate = trx.date || trx.transactionDate?.split(' ')[0];
        existing.lastPaymentMethod = trx.paymentMethod;
        existing.name = metaMap[key]?.name || rawName;
        if (!existing.mapsUrl && trx.mapsUrl) {
          existing.mapsUrl = trx.mapsUrl;
        }
        existing.lastItems = (trx.items || []).filter(
          (i) => (Number(i.price) || 0) >= 0 && !String(i.sku || '').toUpperCase().includes('PROMO')
        );
      }

      map.set(key, existing);
    });

    return Array.from(map.values()).sort((a, b) => {
      if (b.orderCount !== a.orderCount) return b.orderCount - a.orderCount;
      if (b.lastOrderEpoch !== a.lastOrderEpoch) return b.lastOrderEpoch - a.lastOrderEpoch;
      return a.name.localeCompare(b.name);
    });
  }
}
