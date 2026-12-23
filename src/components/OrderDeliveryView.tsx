import React, { useMemo, useState, useCallback } from 'react';
import { Button, Card, Input } from '@heroui/react';
import {
  Truck,
  MapPin,
  ExternalLink,
  Edit3,
  Eye,
  ClipboardPaste,
  Search,
  ChevronLeft,
  ChevronRight,
  Users,
  Receipt,
  Phone,
  RotateCcw,
  Trash2,
  Plus,
  Check,
  Wallet,
  TrendingUp,
} from 'lucide-react';
import { FinanceRecord, Product, TransactionReceipt } from '../types';
import { formatRupiah, normalizeDateToYmd } from '../services/storageService';
import {
  CustomerBookService,
  CustomerSummary,
  normalizeCustomerKey,
} from '../services/customerBookService';
import { AnimatedTabPill } from './ui/motion/MotionPrimitives';
import { PasteOrderModal, ImportedOrderPayload } from './PasteOrderModal';

interface OrderDeliveryViewProps {
  transactions: TransactionReceipt[];
  finances: FinanceRecord[];
  products: Product[];
  isRedPriceMode: boolean;
  onViewReceipt: (receipt: TransactionReceipt) => void;
  onEditReceipt: (receipt: TransactionReceipt) => void;
  onImportOrderToCart: (payload: ImportedOrderPayload) => void;
  onCreateOrderReceiptDirect: (payload: ImportedOrderPayload) => Promise<void> | void;
  onReorderCustomer: (customer: CustomerSummary) => void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;
}

function getTodayYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function formatReadableDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (isNaN(dt.getTime())) return ymd;
  return dt.toLocaleDateString('id-ID', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function extractMapsUrl(text?: string): string | undefined {
  if (!text) return undefined;
  const match = text.match(/https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.com)[^\s]*/i);
  return match ? match[0] : undefined;
}

export const OrderDeliveryView: React.FC<OrderDeliveryViewProps> = ({
  transactions,
  finances,
  products,
  isRedPriceMode,
  onViewReceipt,
  onEditReceipt,
  onImportOrderToCart,
  onCreateOrderReceiptDirect,
  onReorderCustomer,
  onShowToast,
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(getTodayYmd);
  const [subTab, setSubTab] = useState<'ORDERS' | 'CUSTOMERS'>('ORDERS');
  const [orderFilter, setOrderFilter] = useState<'ALL' | 'DELIVERY'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);

  // Customer Book editor state
  const [customerRevision, setCustomerRevision] = useState(0);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editMapsUrl, setEditMapsUrl] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const customerDirectory = useMemo(
    () => CustomerBookService.buildCustomerDirectory(transactions),
    [transactions, customerRevision]
  );

  const customerByKey = useMemo(() => {
    const map = new Map<string, CustomerSummary>();
    customerDirectory.forEach((c) => map.set(c.key, c));
    return map;
  }, [customerDirectory]);

  // Transactions for the selected date (exclude voided)
  const dayTransactions = useMemo(() => {
    return transactions
      .filter((t) => {
        const rawId = String(t.id || '').trim().toUpperCase();
        if (t.status === 'VOIDED' || rawId.startsWith('VOIDED-') || rawId.startsWith('#VOIDED-')) {
          return false;
        }
        const ymd = t.dateYmd && /^\d{4}-\d{2}-\d{2}$/.test(t.dateYmd)
          ? t.dateYmd
          : normalizeDateToYmd(t.date || t.transactionDate || '');
        return ymd === selectedDate;
      })
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  }, [transactions, selectedDate]);

  // Expenses for the selected date (for Laba Bersih)
  const dayExpensesTotal = useMemo(() => {
    return (finances || [])
      .filter((f) => {
        if (f.type !== 'EXPENSE') return false;
        const ymd = f.dateYmd && /^\d{4}-\d{2}-\d{2}$/.test(f.dateYmd)
          ? f.dateYmd
          : normalizeDateToYmd(f.date || f.dateTimeStr || '');
        return ymd === selectedDate;
      })
      .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
  }, [finances, selectedDate]);

  const metrics = useMemo(() => {
    let deliveryCount = 0;
    let totalShipping = 0;
    let grossMargin = 0;
    let totalOmset = 0;

    dayTransactions.forEach((t) => {
      totalOmset += Number(t.total) || 0;
      grossMargin += Number(t.margin) || 0;
      const fee = Number(t.shippingFee) || 0;
      if (fee > 0) totalShipping += fee;
      const hasDeliveryInfo =
        fee > 0 || Boolean(t.mapsUrl) || Boolean(t.notes && t.notes.trim()) || Boolean(extractMapsUrl(t.notes));
      if (hasDeliveryInfo) deliveryCount += 1;
    });

    return {
      totalOrders: dayTransactions.length,
      deliveryCount,
      totalShipping,
      grossMargin,
      dayExpensesTotal,
      netProfit: grossMargin - dayExpensesTotal,
      totalOmset,
    };
  }, [dayTransactions, dayExpensesTotal]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dayTransactions.filter((t) => {
      const hasDelivery =
        (Number(t.shippingFee) || 0) > 0 ||
        Boolean(t.mapsUrl) ||
        Boolean(t.notes && t.notes.trim());
      if (orderFilter === 'DELIVERY' && !hasDelivery) return false;
      if (!q) return true;
      const itemNames = (t.items || []).map((i) => i.name).join(' ').toLowerCase();
      return (
        String(t.id || '').toLowerCase().includes(q) ||
        String(t.customerName || '').toLowerCase().includes(q) ||
        String(t.notes || '').toLowerCase().includes(q) ||
        String(t.paymentMethod || '').toLowerCase().includes(q) ||
        itemNames.includes(q)
      );
    });
  }, [dayTransactions, orderFilter, searchQuery]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return customerDirectory;
    return customerDirectory.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.phone && c.phone.toLowerCase().includes(q)) ||
        (c.address && c.address.toLowerCase().includes(q)) ||
        (c.notes && c.notes.toLowerCase().includes(q))
    );
  }, [customerDirectory, searchQuery]);

  const handleStartEditCustomer = useCallback((cust?: CustomerSummary) => {
    if (cust) {
      setEditingKey(cust.key);
      setEditName(cust.name);
      setEditPhone(cust.phone || '');
      setEditAddress(cust.address || '');
      setEditMapsUrl(cust.mapsUrl || '');
      setEditNotes(cust.notes || '');
    } else {
      setEditingKey('__NEW__');
      setEditName(searchQuery.trim());
      setEditPhone('');
      setEditAddress('');
      setEditMapsUrl('');
      setEditNotes('');
    }
  }, [searchQuery]);

  const handleSaveCustomer = () => {
    const cleanName = editName.trim();
    if (!cleanName) {
      onShowToast?.('Nama pelanggan wajib diisi', 'error');
      return;
    }
    CustomerBookService.saveMeta({
      name: cleanName,
      phone: editPhone,
      address: editAddress,
      mapsUrl: editMapsUrl,
      notes: editNotes,
    });
    setCustomerRevision((v) => v + 1);
    setEditingKey(null);
    onShowToast?.(`Pelanggan "${cleanName}" tersimpan`, 'success');
  };

  const handleDeleteCustomer = (cust: CustomerSummary) => {
    CustomerBookService.removeMeta(cust.key);
    setCustomerRevision((v) => v + 1);
    if (editingKey === cust.key) setEditingKey(null);
    onShowToast?.(`Kontak "${cust.name}" dihapus`, 'info');
  };

  const todayYmd = getTodayYmd();

  return (
    <div className="space-y-4 pb-24 max-w-7xl mx-auto">
      {/* Header & Controls */}
      <Card className="bg-[var(--surface)] rounded-2xl p-3.5 sm:p-5 border border-[var(--border)] shadow-none gap-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--foreground)] tracking-tight truncate">
                Order &amp; Kirim
              </h2>
              <p className="text-xs text-[var(--muted)] truncate">
                {formatReadableDate(selectedDate)} · Koreksi nota, titik Maps &amp; laba bersih
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-[var(--surface-secondary)] border border-[var(--border)] rounded-xl p-0.5 gap-0.5 min-h-[42px]">
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                onPress={() => setSelectedDate((d) => shiftYmd(d, -1))}
                aria-label="Hari sebelumnya"
                className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-lg text-[var(--muted)]"
              >
                <ChevronLeft className="w-4 h-4 m-0" />
              </Button>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
                aria-label="Pilih tanggal order"
                className="bg-transparent text-xs font-bold text-[var(--foreground)] px-1.5 py-1 focus:outline-none cursor-pointer [color-scheme:light] dark:[color-scheme:dark]"
              />
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                onPress={() => setSelectedDate((d) => shiftYmd(d, 1))}
                aria-label="Hari berikutnya"
                className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-lg text-[var(--muted)]"
              >
                <ChevronRight className="w-4 h-4 m-0" />
              </Button>
            </div>

            {selectedDate !== todayYmd && (
              <Button
                size="sm"
                variant="outline"
                onPress={() => setSelectedDate(todayYmd)}
                className="min-h-[42px] px-3 rounded-xl text-xs font-bold bg-[var(--surface-secondary)] border border-[var(--border)]"
              >
                Hari Ini
              </Button>
            )}

            <Button
              size="sm"
              variant="primary"
              onPress={() => setIsPasteModalOpen(true)}
              className="min-h-[42px] px-3.5 rounded-xl text-xs font-bold"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>Tempel Order WA</span>
            </Button>
          </div>
        </div>

        {/* 4 Summary Tiles: Order Kirim, Total Ongkir, Pengeluaran Lain, Laba Bersih */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
          <div className="p-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)]">
            <p className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
              <Receipt className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Order Kirim</span>
            </p>
            <p className="text-base sm:text-lg font-extrabold text-[var(--foreground)] mt-0.5 num-tabular">
              {metrics.deliveryCount} <span className="text-xs font-semibold text-[var(--muted)]">/ {metrics.totalOrders} nota</span>
            </p>
          </div>

          <div className="p-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)]">
            <p className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
              <Truck className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Total Ongkir</span>
            </p>
            <p className="text-base sm:text-lg font-extrabold text-[var(--foreground)] mt-0.5 font-mono num-tabular">
              {formatRupiah(metrics.totalShipping)}
            </p>
          </div>

          <div className="p-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)]">
            <p className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5 text-[var(--danger)]" />
              <span>Pengeluaran Lain</span>
            </p>
            <p className="text-base sm:text-lg font-extrabold text-[var(--danger)] mt-0.5 font-mono num-tabular">
              {formatRupiah(metrics.dayExpensesTotal)}
            </p>
          </div>

          <div
            className={`p-3 rounded-xl border ${
              metrics.netProfit >= 0
                ? 'bg-[var(--success-soft)] border-[var(--success)]/35'
                : 'bg-[var(--danger-soft)] border-[var(--danger)]/35'
            }`}
          >
            <p
              className={`text-[11px] font-semibold flex items-center gap-1.5 ${
                metrics.netProfit >= 0
                  ? 'text-emerald-700 dark:text-[var(--success)]'
                  : 'text-[var(--danger)]'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Laba Bersih</span>
            </p>
            <p
              className={`text-base sm:text-lg font-black mt-0.5 font-mono num-tabular ${
                metrics.netProfit >= 0
                  ? 'text-emerald-700 dark:text-[var(--success)]'
                  : 'text-[var(--danger)]'
              }`}
            >
              {formatRupiah(metrics.netProfit)}
            </p>
            <p className="text-[10px] text-[var(--muted)] truncate num-tabular">
              Margin {formatRupiah(metrics.grossMargin)} − Keluar {formatRupiah(metrics.dayExpensesTotal)}
            </p>
          </div>
        </div>
      </Card>

      {/* Sub-tab Switcher + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label="Bagian Order dan Kirim"
          className="inline-flex items-center p-1 rounded-xl bg-[var(--surface)] border border-[var(--border)] self-start"
        >
          <Button
            size="sm"
            variant="ghost"
            onPress={() => setSubTab('ORDERS')}
            className={`relative min-h-[38px] px-3.5 rounded-lg text-xs font-bold ${
              subTab === 'ORDERS' ? 'text-[var(--accent-foreground)]' : 'text-[var(--muted)]'
            }`}
          >
            {subTab === 'ORDERS' && (
              <AnimatedTabPill
                layoutId="delivery-subtab-pill"
                className="absolute inset-0 rounded-lg bg-[var(--accent)] pointer-events-none"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <Receipt className="w-3.5 h-3.5" />
              <span>Daftar Order ({dayTransactions.length})</span>
            </span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => setSubTab('CUSTOMERS')}
            className={`relative min-h-[38px] px-3.5 rounded-lg text-xs font-bold ${
              subTab === 'CUSTOMERS' ? 'text-[var(--accent-foreground)]' : 'text-[var(--muted)]'
            }`}
          >
            {subTab === 'CUSTOMERS' && (
              <AnimatedTabPill
                layoutId="delivery-subtab-pill"
                className="absolute inset-0 rounded-lg bg-[var(--accent)] pointer-events-none"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              <span>Buku Pelanggan ({customerDirectory.length})</span>
            </span>
          </Button>
        </div>

        <div className="flex items-center gap-2 flex-1 sm:max-w-sm">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none z-10" />
            <Input
              fullWidth
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                subTab === 'ORDERS' ? 'Cari nota, nama, alamat...' : 'Cari nama, WA, alamat...'
              }
              className="pl-9 pr-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs sm:text-sm min-h-[42px]"
            />
          </div>
          {subTab === 'CUSTOMERS' && (
            <Button
              size="sm"
              variant="primary"
              onPress={() => handleStartEditCustomer()}
              className="min-h-[42px] px-3 rounded-xl text-xs font-bold shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>Tambah</span>
            </Button>
          )}
        </div>
      </div>

      {/* Sub-tab 1: Daftar Order */}
      {subTab === 'ORDERS' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={orderFilter === 'ALL' ? 'primary' : 'outline'}
              onPress={() => setOrderFilter('ALL')}
              className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold border ${
                orderFilter === 'ALL'
                  ? 'border-transparent'
                  : 'bg-[var(--surface)] border-[var(--border)] text-[var(--foreground)]'
              }`}
            >
              Semua Nota ({dayTransactions.length})
            </Button>
            <Button
              size="sm"
              variant={orderFilter === 'DELIVERY' ? 'primary' : 'outline'}
              onPress={() => setOrderFilter('DELIVERY')}
              className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold border ${
                orderFilter === 'DELIVERY'
                  ? 'border-transparent'
                  : 'bg-[var(--surface)] border-[var(--border)] text-[var(--foreground)]'
              }`}
            >
              Ada Pengiriman ({metrics.deliveryCount})
            </Button>
          </div>

          {filteredOrders.length === 0 ? (
            <Card className="bg-[var(--surface)] rounded-2xl p-10 border border-[var(--border)] shadow-none text-center items-center gap-2">
              <div className="w-12 h-12 rounded-xl bg-[var(--surface-secondary)] text-[var(--muted)] flex items-center justify-center">
                <Truck className="w-6 h-6" />
              </div>
              <p className="text-sm font-bold text-[var(--foreground)]">
                Belum ada order di tanggal ini
              </p>
              <p className="text-xs text-[var(--muted)] max-w-xs">
                Tempel teks pesanan WhatsApp atau lakukan transaksi di Kasir untuk langsung muncul di sini.
              </p>
              <Button
                size="sm"
                variant="primary"
                onPress={() => setIsPasteModalOpen(true)}
                className="mt-2 min-h-[42px] px-4 rounded-xl text-xs font-bold"
              >
                <ClipboardPaste className="w-4 h-4" />
                <span>Tempel Order WA</span>
              </Button>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredOrders.map((trx) => {
                const custMeta = trx.customerName
                  ? customerByKey.get(normalizeCustomerKey(trx.customerName))
                  : undefined;
                const mapsLink = trx.mapsUrl || extractMapsUrl(trx.notes) || custMeta?.mapsUrl;
                const itemSummary = (trx.items || [])
                  .slice(0, 3)
                  .map((i) => `${i.qty}x ${i.name}`)
                  .join(', ');

                return (
                  <Card
                    key={trx.id}
                    className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] shadow-none gap-2.5 flex flex-col justify-between"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-extrabold text-[var(--foreground)] truncate">
                            {trx.customerName || 'Pelanggan Umum'}
                          </h3>
                          <p className="text-[11px] text-[var(--muted)] font-mono truncate">
                            {trx.id} · {trx.websiteTime || trx.transactionDate?.split(' ')[1] || '-'} · {trx.paymentMethod}
                          </p>
                        </div>
                        <p className="text-sm sm:text-base font-black font-mono text-[var(--accent)] num-tabular shrink-0">
                          {formatRupiah(trx.total)}
                        </p>
                      </div>

                      <p className="text-xs text-[var(--muted)] line-clamp-2">
                        {itemSummary}
                        {(trx.items || []).length > 3 ? ` +${trx.items.length - 3} item` : ''}
                      </p>

                      {(trx.shippingFee || trx.notes || custMeta?.address) && (
                        <div className="text-[11px] text-[var(--muted)] space-y-0.5 pt-1 border-t border-dashed border-[var(--border)]">
                          {trx.shippingFee && trx.shippingFee > 0 ? (
                            <p className="text-emerald-700 dark:text-[var(--success)] font-semibold">
                              Ongkir: {formatRupiah(trx.shippingFee)}
                            </p>
                          ) : null}
                          {(trx.notes || custMeta?.address) && (
                            <p className="flex items-start gap-1.5">
                              <MapPin className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                              <span className="break-words">{trx.notes || custMeta?.address}</span>
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--separator)]">
                      {mapsLink && (
                        <a
                          href={mapsLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[40px] rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[var(--accent)] text-xs font-bold hover:opacity-90"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Buka Maps</span>
                        </a>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onPress={() => onViewReceipt(trx)}
                        className="min-h-[40px] px-3 rounded-xl text-xs font-bold bg-[var(--surface-secondary)] border border-[var(--border)]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Struk</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onPress={() => onEditReceipt(trx)}
                        className="min-h-[40px] px-3 rounded-xl text-xs font-bold bg-[var(--surface-secondary)] border border-[var(--border)] ml-auto"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Edit Nota</span>
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: Buku Pelanggan */}
      {subTab === 'CUSTOMERS' && (
        <div className="space-y-3">
          {editingKey && (
            <Card className="bg-[var(--accent-soft)]/35 rounded-2xl p-4 border border-[var(--accent)]/40 shadow-none gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-extrabold text-[var(--foreground)]">
                  {editingKey === '__NEW__' ? 'Tambah Pelanggan Baru' : 'Edit Kontak & Alamat Pelanggan'}
                </p>
                <button
                  type="button"
                  onClick={() => setEditingKey(null)}
                  className="text-xs font-semibold text-[var(--muted)] hover:text-[var(--foreground)] cursor-pointer"
                >
                  Batal
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  fullWidth
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="Nama pelanggan (wajib)"
                  className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs min-h-[42px]"
                />
                <Input
                  fullWidth
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  placeholder="No. WhatsApp (opsional)"
                  className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs min-h-[42px]"
                />
                <Input
                  fullWidth
                  type="text"
                  value={editAddress}
                  onChange={(e) => setEditAddress(e.target.value)}
                  placeholder="Alamat / patokan antar"
                  className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs min-h-[42px]"
                />
                <Input
                  fullWidth
                  type="url"
                  value={editMapsUrl}
                  onChange={(e) => setEditMapsUrl(e.target.value)}
                  placeholder="Tautan Google Maps (https://...)"
                  className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs min-h-[42px]"
                />
              </div>
              <Input
                fullWidth
                type="text"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="Catatan kebiasaan pelanggan (opsional)"
                className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs min-h-[42px]"
              />
              <Button
                size="sm"
                variant="primary"
                onPress={handleSaveCustomer}
                className="min-h-[42px] rounded-xl text-xs font-bold self-end px-4"
              >
                <Check className="w-4 h-4" />
                <span>Simpan Pelanggan</span>
              </Button>
            </Card>
          )}

          {filteredCustomers.length === 0 ? (
            <Card className="bg-[var(--surface)] rounded-2xl p-10 border border-[var(--border)] shadow-none text-center items-center gap-2">
              <Users className="w-8 h-8 text-[var(--muted)] opacity-60" />
              <p className="text-sm font-bold text-[var(--foreground)]">
                Belum ada pelanggan tersimpan
              </p>
              <p className="text-xs text-[var(--muted)] max-w-xs">
                Alamat dan titik Maps dari Tempel Order WA akan otomatis masuk ke sini.
              </p>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredCustomers.map((cust) => (
                <Card
                  key={cust.key}
                  className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] shadow-none gap-2.5 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-extrabold text-[var(--foreground)] truncate">
                          {cust.name}
                        </h3>
                        <p className="text-[11px] text-[var(--muted)] num-tabular">
                          {cust.orderCount}x order · {formatRupiah(cust.totalSpent)}
                          {cust.lastOrderDate ? ` · Terakhir ${cust.lastOrderDate}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          isIconOnly
                          size="sm"
                          variant="outline"
                          onPress={() => handleStartEditCustomer(cust)}
                          aria-label={`Edit ${cust.name}`}
                          className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)]"
                        >
                          <Edit3 className="w-3.5 h-3.5 m-0" />
                        </Button>
                        {(cust.phone || cust.address || cust.mapsUrl || cust.notes || cust.orderCount === 0) && (
                          <Button
                            isIconOnly
                            size="sm"
                            variant="outline"
                            onPress={() => handleDeleteCustomer(cust)}
                            aria-label={`Hapus kontak ${cust.name}`}
                            className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/30 text-[var(--danger)]"
                          >
                            <Trash2 className="w-3.5 h-3.5 m-0" />
                          </Button>
                        )}
                      </div>
                    </div>

                    {(cust.phone || cust.address || cust.notes) && (
                      <div className="text-[11px] text-[var(--muted)] space-y-0.5">
                        {cust.phone && (
                          <p className="flex items-center gap-1.5">
                            <Phone className="w-3 h-3 text-[var(--accent)] shrink-0" />
                            <span className="font-mono">{cust.phone}</span>
                          </p>
                        )}
                        {cust.address && (
                          <p className="flex items-start gap-1.5">
                            <MapPin className="w-3 h-3 text-[var(--accent)] shrink-0 mt-0.5" />
                            <span className="break-words">{cust.address}</span>
                          </p>
                        )}
                        {cust.notes && <p className="italic">Catatan: {cust.notes}</p>}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--separator)]">
                    {cust.mapsUrl && (
                      <a
                        href={cust.mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[40px] rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[var(--accent)] text-xs font-bold hover:opacity-90"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Buka Maps</span>
                      </a>
                    )}
                    <Button
                      size="sm"
                      variant="primary"
                      isDisabled={cust.lastItems.length === 0}
                      onPress={() => onReorderCustomer(cust)}
                      className="min-h-[40px] px-3 rounded-xl text-xs font-bold ml-auto"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Ulangi Order</span>
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      <PasteOrderModal
        isOpen={isPasteModalOpen}
        products={products}
        isRedPriceMode={isRedPriceMode}
        onClose={() => setIsPasteModalOpen(false)}
        onImportToCart={onImportOrderToCart}
        onCreateReceiptDirect={async (payload) => {
          await onCreateOrderReceiptDirect(payload);
          setCustomerRevision((v) => v + 1);
        }}
        onShowToast={onShowToast}
      />
    </div>
  );
};
