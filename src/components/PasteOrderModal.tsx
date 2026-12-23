import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Button, Chip, Input, Modal } from '@heroui/react';
import {
  X,
  ClipboardPaste,
  Receipt,
  ShoppingCart,
  User,
  Banknote,
  CreditCard,
  QrCode,
  Truck,
  MapPin,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Minus,
  Trash2,
  ExternalLink,
  RotateCcw,
  Loader2,
} from 'lucide-react';
import { PaymentMethod, Product } from '../types';
import { formatRupiah } from '../services/storageService';
import { useOverlayHistory } from '../utils/useOverlayHistory';
import {
  parseWhatsAppOrder,
  ParsedOrderItem,
  buildOrderNotesSummary,
} from '../utils/parseWhatsAppOrder';

export interface ImportedOrderPayload {
  trxId?: string;
  customerName?: string;
  paymentMethod: PaymentMethod;
  items: Array<{
    productId: string;
    sku: string;
    name: string;
    qty: number;
    unitPrice: number;
    regularPrice: number;
    redPrice: number;
    cost: number;
    isRedPrice: boolean;
  }>;
  discount: number;
  shippingFee: number;
  notes?: string;
  address?: string;
  mapsUrl?: string;
}

interface PasteOrderModalProps {
  isOpen: boolean;
  products: Product[];
  isRedPriceMode: boolean;
  onClose: () => void;
  onImportToCart: (payload: ImportedOrderPayload) => void;
  onCreateReceiptDirect: (payload: ImportedOrderPayload) => Promise<void> | void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;
}

export const PasteOrderModal: React.FC<PasteOrderModalProps> = ({
  isOpen,
  products,
  isRedPriceMode,
  onClose,
  onImportToCart,
  onCreateReceiptDirect,
  onShowToast,
}) => {
  const [rawText, setRawText] = useState('');
  const [trxId, setTrxId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [items, setItems] = useState<ParsedOrderItem[]>([]);
  const [discount, setDiscount] = useState(0);
  const [shippingFee, setShippingFee] = useState(0);
  const [shippingLabel, setShippingLabel] = useState('');
  const [eta, setEta] = useState('');
  const [address, setAddress] = useState('');
  const [mapsUrl, setMapsUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [hasParsed, setHasParsed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useOverlayHistory(isOpen, onClose, 'paste-wa-order-modal');

  const selectableProducts = useMemo(() => {
    return (products || [])
      .filter((p) => {
        const skuUpper = String(p.sku || '').toUpperCase();
        const catUpper = String(p.category || '').toUpperCase();
        return !skuUpper.includes('PROMO') && catUpper !== 'PROMO' && catUpper !== 'DAFTAR PROMO';
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [products]);

  const productById = useMemo(() => {
    const map = new Map<string, Product>();
    selectableProducts.forEach((p) => map.set(p.id, p));
    return map;
  }, [selectableProducts]);

  const applyParsedFromText = useCallback(
    (text: string) => {
      if (!text.trim()) {
        setHasParsed(false);
        setTrxId('');
        setCustomerName('');
        setPaymentMethod('CASH');
        setItems([]);
        setDiscount(0);
        setShippingFee(0);
        setShippingLabel('');
        setEta('');
        setAddress('');
        setMapsUrl('');
        setNotes('');
        return;
      }

      const parsed = parseWhatsAppOrder(text, selectableProducts);
      setTrxId(parsed.trxId || '');
      setCustomerName(parsed.customerName || '');
      setPaymentMethod(parsed.paymentMethod);
      setItems(parsed.items);
      setDiscount(parsed.discount || 0);
      setShippingFee(parsed.shippingFee || 0);
      setShippingLabel(parsed.shippingLabel || '');
      setEta(parsed.eta || '');
      setAddress(parsed.address || '');
      setMapsUrl(parsed.mapsUrl || '');
      setNotes(parsed.notes || '');
      setHasParsed(true);
    },
    [selectableProducts]
  );

  useEffect(() => {
    if (!isOpen) {
      setIsSubmitting(false);
      return;
    }
  }, [isOpen]);

  const handleRawTextChange = (value: string) => {
    setRawText(value);
    applyParsedFromText(value);
  };

  const handlePasteFromClipboard = async () => {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        onShowToast?.('Browser tidak mendukung tempel otomatis, tempel manual di kotak teks.', 'info');
        return;
      }
      const clipText = await navigator.clipboard.readText();
      if (!clipText || !clipText.trim()) {
        onShowToast?.('Clipboard masih kosong. Salin pesan pesanan WA terlebih dahulu.', 'info');
        return;
      }
      setRawText(clipText);
      applyParsedFromText(clipText);
      onShowToast?.('Teks pesanan berhasil ditempel & dibaca otomatis', 'success');
    } catch {
      onShowToast?.('Izin clipboard ditolak. Tekan lama lalu pilih Tempel di kotak teks.', 'info');
    }
  };

  const handleClear = () => {
    setRawText('');
    applyParsedFromText('');
  };

  const handleSelectProductForItem = (index: number, productId: string) => {
    const product = productById.get(productId);
    setItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        if (!product) {
          return {
            ...item,
            matchedProductId: null,
            matchedSku: null,
            matchedName: null,
            matchConfidence: 'NONE',
          };
        }
        const defaultPrice =
          isRedPriceMode && product.redPrice && product.redPrice > 0
            ? product.redPrice
            : product.price;
        const nextUnitPrice = item.unitPrice > 0 ? item.unitPrice : defaultPrice;
        return {
          ...item,
          matchedProductId: product.id,
          matchedSku: product.sku,
          matchedName: product.name,
          matchConfidence: 'EXACT',
          unitPrice: nextUnitPrice,
          lineTotal: nextUnitPrice * item.qty,
        };
      })
    );
  };

  const handleUpdateItemQty = (index: number, nextQty: number) => {
    const safeQty = Math.max(1, nextQty);
    setItems((prev) =>
      prev.map((item, idx) =>
        idx === index
          ? {
              ...item,
              qty: safeQty,
              lineTotal: item.unitPrice * safeQty,
            }
          : item
      )
    );
  };

  const handleUpdateItemPrice = (index: number, nextPrice: number) => {
    const safePrice = Math.max(0, nextPrice);
    setItems((prev) =>
      prev.map((item, idx) =>
        idx === index
          ? {
              ...item,
              unitPrice: safePrice,
              lineTotal: safePrice * item.qty,
            }
          : item
      )
    );
  };

  const handleRemoveItem = (index: number) => {
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const subtotal = useMemo(
    () => items.reduce((sum, i) => sum + i.qty * i.unitPrice, 0),
    [items]
  );
  const finalTotal = Math.max(0, subtotal - discount + shippingFee);
  const totalQty = useMemo(() => items.reduce((sum, i) => sum + i.qty, 0), [items]);
  const unmatchedCount = useMemo(
    () => items.filter((i) => !i.matchedProductId).length,
    [items]
  );

  const buildPayload = (): ImportedOrderPayload | null => {
    if (items.length === 0) return null;
    const mappedItems = items.map((item, idx) => {
      const product = item.matchedProductId ? productById.get(item.matchedProductId) : undefined;
      if (product) {
        const regularPrice = product.price;
        const redPrice = product.redPrice && product.redPrice > 0 ? product.redPrice : regularPrice;
        const unitPrice = item.unitPrice > 0 ? item.unitPrice : (isRedPriceMode ? redPrice : regularPrice);
        return {
          productId: product.id,
          sku: product.sku,
          name: product.name,
          qty: item.qty,
          unitPrice,
          regularPrice,
          redPrice,
          cost: product.cost || 0,
          isRedPrice: unitPrice === redPrice && redPrice !== regularPrice ? true : isRedPriceMode,
        };
      }
      const fallbackSku = `WA-${String(idx + 1).padStart(2, '0')}`;
      return {
        productId: `wa-custom-${Date.now()}-${idx}`,
        sku: fallbackSku,
        name: item.rawName,
        qty: item.qty,
        unitPrice: item.unitPrice,
        regularPrice: item.unitPrice,
        redPrice: item.unitPrice,
        cost: 0,
        isRedPrice: isRedPriceMode,
      };
    });

    return {
      trxId: trxId.trim() || undefined,
      customerName: customerName.trim() || undefined,
      paymentMethod,
      items: mappedItems,
      discount,
      shippingFee,
      notes: buildOrderNotesSummary({ address, notes }),
      address: address.trim() || undefined,
      mapsUrl: mapsUrl.trim() || undefined,
    };
  };

  const handleToCart = () => {
    const payload = buildPayload();
    if (!payload) {
      onShowToast?.('Belum ada item pesanan yang terbaca.', 'error');
      return;
    }
    onImportToCart(payload);
    handleClear();
    onClose();
  };

  const handleDirectReceipt = async () => {
    if (isSubmitting) return;
    const payload = buildPayload();
    if (!payload) {
      onShowToast?.('Belum ada item pesanan yang terbaca.', 'error');
      return;
    }
    setIsSubmitting(true);
    try {
      await onCreateReceiptDirect(payload);
      handleClear();
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="opaque"
    >
      <Modal.Container placement="auto" size="lg" className="p-0 sm:p-4">
        <Modal.Dialog
          aria-label="Tempel Pesanan WhatsApp"
          className="relative p-0 gap-0 overflow-hidden bg-[var(--overlay)] text-[var(--overlay-foreground)] border-t sm:border border-[var(--border)] rounded-t-3xl sm:rounded-2xl shadow-2xl max-h-[92dvh] w-full flex flex-col"
        >
          <div className="w-10 h-1 rounded-full bg-[var(--separator)] mx-auto mt-2.5 sm:hidden shrink-0" />

          {/* Header */}
          <Modal.Header className="px-4 sm:px-5 py-3 border-b border-[var(--border)] bg-[var(--overlay)] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
                <ClipboardPaste className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <Modal.Heading className="text-sm sm:text-base font-extrabold text-[var(--foreground)] truncate">
                  Tempel Pesanan WA
                </Modal.Heading>
                <p className="text-[11px] text-[var(--muted)] truncate">
                  Otomatis baca item, nama, ongkir &amp; langsung jadi struk
                </p>
              </div>
            </div>
            <Button
              isIconOnly
              size="sm"
              variant="outline"
              onPress={onClose}
              aria-label="Tutup tempel pesanan"
              className="w-10 h-10 min-w-[40px] min-h-[40px] p-0 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[var(--muted)] shrink-0"
            >
              <X className="w-4 h-4 m-0" />
            </Button>
          </Modal.Header>

          {/* Body */}
          <Modal.Body className="!mt-0 flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-3.5 space-y-3.5">
            {/* Paste Input Area */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="wa-order-paste-textarea"
                  className="text-xs font-bold text-[var(--foreground)]"
                >
                  Teks Pesanan WhatsApp
                </label>
                <div className="flex items-center gap-1.5">
                  {rawText && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={handleClear}
                      className="min-h-[36px] px-2.5 rounded-xl text-xs font-semibold text-[var(--muted)]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Bersihkan</span>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={handlePasteFromClipboard}
                    className="min-h-[36px] px-3 rounded-xl text-xs font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--foreground)]"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Tempel</span>
                  </Button>
                </div>
              </div>

              <textarea
                id="wa-order-paste-textarea"
                value={rawText}
                onChange={(e) => handleRawTextChange(e.target.value)}
                rows={5}
                placeholder={`Tempel format pesanan seperti:\n*PESANAN BARU - ORTUKILL KEDIRI*\nNo. Transaksi: TRX-266130\nNama Pemesan: Bas\nMetode Bayar: CASH\n1. *PROST LAGER 620 ml* (2x) = Rp 94.000`}
                className="w-full p-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)] text-xs text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)] resize-y leading-relaxed"
              />
            </div>

            {/* Parsed Preview */}
            {hasParsed && (
              <div className="space-y-3">
                {/* Warning / Status Banner */}
                {items.length === 0 ? (
                  <div className="p-3 rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/35 flex items-start gap-2 text-xs text-[var(--danger)]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Daftar item belum terbaca. Pastikan ada baris seperti{' '}
                      <strong className="font-mono">1. NAMA PRODUK (2x) = Rp 94.000</strong>.
                    </span>
                  </div>
                ) : unmatchedCount > 0 ? (
                  <div className="p-3 rounded-xl bg-[var(--warning-soft)] border border-[var(--warning)]/40 flex items-start gap-2 text-xs text-amber-800 dark:text-[var(--warning)]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {unmatchedCount} item belum cocok otomatis dengan katalog. Pilih produknya di bawah
                      agar stok &amp; laporan Google Sheets tetap akurat.
                    </span>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-xl bg-[var(--success-soft)] border border-[var(--success)]/35 flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-[var(--success)]">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      {items.length} item ({totalQty} botol) berhasil dibaca &amp; cocok dengan katalog!
                    </span>
                  </div>
                )}

                {/* Meta Fields */}
                <div className="p-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-secondary)] space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label
                        htmlFor="wa-parsed-trx-id"
                        className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider"
                      >
                        No. Transaksi
                      </label>
                      <Input
                        fullWidth
                        id="wa-parsed-trx-id"
                        type="text"
                        value={trxId}
                        onChange={(e) => setTrxId(e.target.value)}
                        placeholder="Otomatis jika kosong"
                        className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs font-mono font-bold text-[var(--foreground)] min-h-[42px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="wa-parsed-customer"
                        className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider flex items-center gap-1"
                      >
                        <User className="w-3 h-3 text-[var(--accent)]" />
                        <span>Nama Pemesan</span>
                      </label>
                      <Input
                        fullWidth
                        id="wa-parsed-customer"
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Nama pelanggan"
                        className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs font-semibold text-[var(--foreground)] min-h-[42px]"
                      />
                    </div>
                  </div>

                  {/* Payment Method Selector */}
                  <div className="space-y-1">
                    <span className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider block">
                      Metode Bayar
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'CASH', label: 'Tunai', icon: Banknote },
                          { id: 'TRANSFER', label: 'Transfer', icon: CreditCard },
                          { id: 'QRIS', label: 'QRIS', icon: QrCode },
                        ] as const
                      ).map((pm) => {
                        const Icon = pm.icon;
                        const active = paymentMethod === pm.id;
                        return (
                          <Button
                            key={pm.id}
                            fullWidth
                            size="sm"
                            variant={active ? 'primary' : 'outline'}
                            onPress={() => setPaymentMethod(pm.id)}
                            className={`min-h-[42px] px-2 rounded-xl text-xs font-bold border ${
                              active
                                ? 'border-transparent'
                                : 'bg-[var(--surface)] border-[var(--border)] text-[var(--foreground)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{pm.label}</span>
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Parsed Items List */}
                {items.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider px-0.5">
                      Daftar Pesanan ({items.length} baris · {totalQty} botol)
                    </p>
                    {items.map((item, idx) => {
                      const matchedProduct = item.matchedProductId
                        ? productById.get(item.matchedProductId)
                        : null;
                      return (
                        <div
                          key={`${item.rawName}-${idx}`}
                          className={`p-3 rounded-2xl border space-y-2.5 ${
                            matchedProduct
                              ? 'bg-[var(--surface)] border-[var(--border)]'
                              : 'bg-[var(--warning-soft)]/50 border-[var(--warning)]/50'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <Chip
                                  size="sm"
                                  variant="soft"
                                  color={matchedProduct ? 'success' : 'warning'}
                                  className="text-[10px] font-bold rounded-md shrink-0"
                                >
                                  <Chip.Label>
                                    {matchedProduct ? 'Cocok Katalog' : 'Belum Cocok'}
                                  </Chip.Label>
                                </Chip>
                                {matchedProduct && (
                                  <span className="text-[10px] font-mono text-[var(--muted)]">
                                    {matchedProduct.sku} · Sisa {matchedProduct.stock}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs font-extrabold text-[var(--foreground)] leading-snug">
                                {item.rawName}
                              </p>
                            </div>
                            <Button
                              isIconOnly
                              size="sm"
                              variant="ghost"
                              onPress={() => handleRemoveItem(idx)}
                              aria-label={`Hapus ${item.rawName}`}
                              className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-xl text-[var(--muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] shrink-0"
                            >
                              <Trash2 className="w-4 h-4 m-0" />
                            </Button>
                          </div>

                          {/* Product Mapping Dropdown */}
                          <select
                            aria-label={`Pilih produk katalog untuk ${item.rawName}`}
                            value={item.matchedProductId || ''}
                            onChange={(e) => handleSelectProductForItem(idx, e.target.value)}
                            className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)] text-xs font-semibold text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40"
                          >
                            <option value="">-- Item kustom (tidak potong stok katalog) --</option>
                            {selectableProducts.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.sku}) · Stok {p.stock}
                              </option>
                            ))}
                          </select>

                          {/* Qty & Price Controls */}
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="relative flex items-center">
                              <span className="absolute left-2.5 text-[11px] font-mono font-bold text-[var(--muted)] pointer-events-none">
                                Rp
                              </span>
                              <Input
                                type="text"
                                inputMode="numeric"
                                aria-label={`Harga satuan ${item.rawName}`}
                                value={item.unitPrice === 0 ? '' : item.unitPrice.toLocaleString('id-ID')}
                                onChange={(e) => {
                                  const num = Number(e.target.value.replace(/\D/g, '')) || 0;
                                  handleUpdateItemPrice(idx, num);
                                }}
                                className="w-28 pl-8 pr-2 py-1.5 bg-[var(--surface-secondary)] border border-[var(--border)] rounded-xl text-xs font-mono font-bold text-[var(--foreground)] min-h-[40px]"
                              />
                            </div>

                            <div className="flex items-center gap-2">
                              <div className="flex items-center gap-1 bg-[var(--surface-secondary)] border border-[var(--border)] rounded-xl p-1">
                                <Button
                                  isIconOnly
                                  size="sm"
                                  variant="outline"
                                  onPress={() => handleUpdateItemQty(idx, item.qty - 1)}
                                  aria-label={`Kurangi ${item.rawName}`}
                                  className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-lg bg-[var(--surface)] border border-[var(--border)]"
                                >
                                  <Minus className="w-3.5 h-3.5 m-0" />
                                </Button>
                                <span className="text-xs font-extrabold font-mono num-tabular min-w-[26px] text-center">
                                  {item.qty}
                                </span>
                                <Button
                                  isIconOnly
                                  size="sm"
                                  variant="primary"
                                  onPress={() => handleUpdateItemQty(idx, item.qty + 1)}
                                  aria-label={`Tambah ${item.rawName}`}
                                  className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-lg"
                                >
                                  <Plus className="w-3.5 h-3.5 m-0" />
                                </Button>
                              </div>
                              <span className="text-xs font-extrabold font-mono num-tabular text-[var(--foreground)] min-w-[78px] text-right">
                                {formatRupiah(item.qty * item.unitPrice)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Ongkir & Info Pengiriman */}
                <div className="p-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-secondary)] space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label
                        htmlFor="wa-parsed-shipping"
                        className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider flex items-center gap-1"
                      >
                        <Truck className="w-3 h-3 text-[var(--accent)]" />
                        <span>Ongkir</span>
                      </label>
                      <Input
                        fullWidth
                        id="wa-parsed-shipping"
                        type="text"
                        inputMode="numeric"
                        value={shippingFee === 0 ? '' : shippingFee.toLocaleString('id-ID')}
                        onChange={(e) =>
                          setShippingFee(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))
                        }
                        placeholder="0 (Gratis)"
                        className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs font-mono font-bold text-[var(--foreground)] min-h-[42px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="wa-parsed-discount"
                        className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider"
                      >
                        Diskon
                      </label>
                      <Input
                        fullWidth
                        id="wa-parsed-discount"
                        type="text"
                        inputMode="numeric"
                        value={discount === 0 ? '' : discount.toLocaleString('id-ID')}
                        onChange={(e) =>
                          setDiscount(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))
                        }
                        placeholder="0"
                        className="px-3 py-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl text-xs font-mono font-bold text-[var(--foreground)] min-h-[42px]"
                      />
                    </div>
                  </div>

                  {(shippingLabel || eta || address || mapsUrl || notes) && (
                    <div className="pt-2 border-t border-[var(--separator)] space-y-1 text-[11px] text-[var(--muted)]">
                      {shippingLabel && (
                        <p className="flex items-center gap-1.5">
                          <Truck className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{shippingLabel}</span>
                        </p>
                      )}
                      {eta && (
                        <p className="flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                          <span className="truncate">{eta}</span>
                        </p>
                      )}
                      {address && (
                        <p className="flex items-start gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                          <span className="break-words">{address}</span>
                        </p>
                      )}
                      {mapsUrl && (
                        <a
                          href={mapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-[var(--accent)] font-bold hover:underline"
                        >
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          <span>Buka Titik Google Maps</span>
                        </a>
                      )}
                      {notes && <p className="italic">Catatan: {notes}</p>}
                    </div>
                  )}
                </div>
              </div>
            )}
          </Modal.Body>

          {/* Footer */}
          <Modal.Footer className="!mt-0 block px-4 sm:px-5 pt-3 pb-safe border-t border-[var(--border)] bg-[var(--overlay)] shrink-0 space-y-2.5">
            {hasParsed && items.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="text-[var(--muted)] space-x-2 num-tabular">
                  <span>Subtotal {formatRupiah(subtotal)}</span>
                  {shippingFee > 0 && (
                    <span className="text-emerald-700 dark:text-[var(--success)] font-bold">
                      +Ongkir {formatRupiah(shippingFee)}
                    </span>
                  )}
                  {discount > 0 && (
                    <span className="text-[var(--danger)] font-bold">
                      -{formatRupiah(discount)}
                    </span>
                  )}
                </div>
                <span className="text-base sm:text-lg font-black text-[var(--accent)] font-mono num-tabular shrink-0">
                  {formatRupiah(finalTotal)}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Button
                fullWidth
                variant="outline"
                isDisabled={items.length === 0 || isSubmitting}
                onPress={handleToCart}
                className="min-h-[46px] rounded-xl text-xs sm:text-sm font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--foreground)]"
              >
                <ShoppingCart className="w-4 h-4 text-[var(--accent)]" />
                <span>Masuk ke Keranjang</span>
              </Button>
              <Button
                fullWidth
                variant="primary"
                id="btn-create-receipt-from-wa"
                isDisabled={items.length === 0 || isSubmitting}
                onPress={handleDirectReceipt}
                className="min-h-[46px] rounded-xl text-xs sm:text-sm font-extrabold"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Membuat Struk...</span>
                  </>
                ) : (
                  <>
                    <Receipt className="w-4 h-4" />
                    <span>Buat Struk Langsung</span>
                  </>
                )}
              </Button>
            </div>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
