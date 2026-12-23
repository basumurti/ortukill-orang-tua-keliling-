import React, { useState, useEffect, useMemo } from 'react';
import { Button, Input, Modal } from '@heroui/react';
import {
  X,
  Banknote,
  CreditCard,
  QrCode,
  User,
  Truck,
  Check,
  Loader2,
  Edit3,
} from 'lucide-react';
import { PaymentMethod, TransactionReceipt } from '../types';
import { formatRupiah } from '../services/storageService';
import { CustomerBookService } from '../services/customerBookService';
import { useOverlayHistory } from '../utils/useOverlayHistory';

export interface EditReceiptPatch {
  paymentMethod: PaymentMethod;
  customerName?: string;
  shippingFee: number;
}

interface EditReceiptModalProps {
  receipt: TransactionReceipt | null;
  allTransactions?: TransactionReceipt[];
  isOpen: boolean;
  onClose: () => void;
  onSave: (trxId: string, patch: EditReceiptPatch) => Promise<void> | void;
}

export const EditReceiptModal: React.FC<EditReceiptModalProps> = ({
  receipt,
  allTransactions = [],
  isOpen,
  onClose,
  onSave,
}) => {
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [customerName, setCustomerName] = useState('');
  const [shippingFee, setShippingFee] = useState(0);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useOverlayHistory(isOpen && !!receipt, onClose, 'edit-receipt-modal');

  useEffect(() => {
    if (isOpen && receipt) {
      setPaymentMethod(receipt.paymentMethod);
      setCustomerName(receipt.customerName || '');
      setShippingFee(Math.max(0, Number(receipt.shippingFee) || 0));
      setIsDropdownOpen(false);
      setIsSaving(false);
    }
  }, [isOpen, receipt]);

  const customerDirectory = useMemo(
    () => CustomerBookService.buildCustomerDirectory(allTransactions),
    [allTransactions, isOpen]
  );

  const matchingCustomers = useMemo(() => {
    const q = customerName.trim().toLowerCase();
    if (!q) return customerDirectory.slice(0, 5);
    return customerDirectory
      .filter((c) => c.name.toLowerCase().includes(q))
      .slice(0, 5);
  }, [customerDirectory, customerName]);

  const baseSubtotal = useMemo(() => {
    if (!receipt) return 0;
    if (Number(receipt.subtotal) > 0) return Number(receipt.subtotal);
    return (receipt.items || [])
      .filter((i) => (Number(i.price) || 0) >= 0 && !String(i.sku || '').toUpperCase().includes('PROMO'))
      .reduce((sum, i) => sum + (Number(i.total ?? i.subtotal) || i.qty * i.price), 0);
  }, [receipt]);

  const discount = Math.max(0, Number(receipt?.discount) || 0);
  const newTotal = Math.max(0, baseSubtotal - discount + Math.max(0, shippingFee));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receipt || isSaving) return;
    setIsSaving(true);
    try {
      await onSave(receipt.id, {
        paymentMethod,
        customerName: customerName.trim() || undefined,
        shippingFee: Math.max(0, shippingFee),
      });
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  if (!receipt) return null;

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="opaque"
    >
      <Modal.Container placement="auto" size="md" className="p-0 sm:p-4">
        <Modal.Dialog
          aria-label="Koreksi Nota"
          className="relative p-0 gap-0 overflow-hidden bg-[var(--overlay)] text-[var(--overlay-foreground)] border-t sm:border border-[var(--border)] rounded-t-3xl sm:rounded-2xl shadow-2xl max-h-[90dvh] w-full flex flex-col"
        >
          <div className="w-10 h-1 rounded-full bg-[var(--separator)] mx-auto mt-2.5 sm:hidden shrink-0" />

          <Modal.Header className="px-4 sm:px-5 py-3 border-b border-[var(--border)] bg-[var(--overlay)] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
                <Edit3 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <Modal.Heading className="text-sm sm:text-base font-extrabold text-[var(--foreground)] truncate">
                  Koreksi Nota
                </Modal.Heading>
                <p className="text-[11px] font-mono text-[var(--muted)] truncate">
                  {receipt.id} · {receipt.date}
                </p>
              </div>
            </div>
            <Button
              isIconOnly
              size="sm"
              variant="outline"
              onPress={onClose}
              aria-label="Tutup koreksi nota"
              className="w-10 h-10 min-w-[40px] min-h-[40px] p-0 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[var(--muted)] shrink-0"
            >
              <X className="w-4 h-4 m-0" />
            </Button>
          </Modal.Header>

          <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
            <Modal.Body className="!mt-0 flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
              {/* Metode Bayar */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider block">
                  Metode Bayar
                </label>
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
                        type="button"
                        fullWidth
                        variant={active ? 'primary' : 'outline'}
                        onPress={() => setPaymentMethod(pm.id)}
                        className={`min-h-[46px] px-2 rounded-xl text-xs font-bold border ${
                          active
                            ? 'border-transparent'
                            : 'bg-[var(--surface-secondary)] border-[var(--border)] text-[var(--foreground)]'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{pm.label}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>

              {/* Nama Pelanggan */}
              <div className="space-y-1.5 relative">
                <label
                  htmlFor="edit-receipt-customer"
                  className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider flex items-center gap-1.5"
                >
                  <User className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Nama Pelanggan</span>
                </label>
                <Input
                  fullWidth
                  id="edit-receipt-customer"
                  type="text"
                  value={customerName}
                  onFocus={() => setIsDropdownOpen(true)}
                  onBlur={() => window.setTimeout(() => setIsDropdownOpen(false), 150)}
                  onChange={(e) => {
                    setCustomerName(e.target.value);
                    setIsDropdownOpen(true);
                  }}
                  placeholder="Kosongkan jika pelanggan umum"
                  className="px-3 py-2.5 bg-[var(--surface-secondary)] border border-[var(--border)] rounded-xl text-xs sm:text-sm text-[var(--foreground)] min-h-[44px]"
                />
                {isDropdownOpen && matchingCustomers.length > 0 && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--separator)] max-h-36 overflow-y-auto shadow-md">
                    {matchingCustomers.map((cust) => (
                      <button
                        key={cust.key}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setCustomerName(cust.name);
                          setIsDropdownOpen(false);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-[var(--surface-secondary)] flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <span className="font-bold text-[var(--foreground)] truncate">{cust.name}</span>
                        <span className="text-[10px] text-[var(--accent)] font-bold shrink-0">Pilih</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Ongkir */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="edit-receipt-shipping"
                    className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wider flex items-center gap-1.5"
                  >
                    <Truck className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Ongkir Pengiriman</span>
                  </label>
                  {shippingFee > 0 && (
                    <button
                      type="button"
                      onClick={() => setShippingFee(0)}
                      className="text-[11px] font-semibold text-[var(--danger)] hover:underline cursor-pointer"
                    >
                      Gratis
                    </button>
                  )}
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold font-mono text-[var(--muted)] pointer-events-none z-10">
                    Rp
                  </span>
                  <Input
                    fullWidth
                    id="edit-receipt-shipping"
                    type="text"
                    inputMode="numeric"
                    value={shippingFee === 0 ? '' : shippingFee.toLocaleString('id-ID')}
                    onChange={(e) =>
                      setShippingFee(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))
                    }
                    placeholder="0 (Gratis)"
                    className="pl-9 pr-3 py-2.5 bg-[var(--surface-secondary)] border border-[var(--border)] rounded-xl text-sm font-mono font-bold text-[var(--foreground)] min-h-[44px]"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[0, 5000, 10000, 15000, 20000].map((fee) => {
                    const active = shippingFee === fee;
                    return (
                      <Button
                        key={fee}
                        type="button"
                        size="sm"
                        variant={active ? 'primary' : 'outline'}
                        onPress={() => setShippingFee(fee)}
                        className={`min-h-[38px] px-3 rounded-lg text-[11px] font-mono num-tabular ${
                          active
                            ? 'font-bold'
                            : 'bg-[var(--surface-secondary)] border border-[var(--border)] text-[var(--foreground)]'
                        }`}
                      >
                        {fee === 0 ? 'Gratis' : formatRupiah(fee)}
                      </Button>
                    );
                  })}
                </div>
              </div>

              {/* Preview Total Baru */}
              <div className="p-3 rounded-2xl bg-[var(--surface-secondary)] border border-[var(--border)] space-y-1 text-xs">
                <div className="flex justify-between text-[var(--muted)]">
                  <span>Subtotal Barang</span>
                  <span className="font-mono num-tabular">{formatRupiah(baseSubtotal)}</span>
                </div>
                {discount > 0 && (
                  <div className="flex justify-between text-[var(--danger)] font-semibold">
                    <span>Diskon</span>
                    <span className="font-mono num-tabular">-{formatRupiah(discount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-emerald-700 dark:text-[var(--success)] font-semibold">
                  <span>Ongkir</span>
                  <span className="font-mono num-tabular">
                    {shippingFee > 0 ? `+${formatRupiah(shippingFee)}` : 'Gratis'}
                  </span>
                </div>
                <div className="pt-1.5 mt-1 border-t border-[var(--separator)] flex justify-between items-center">
                  <span className="font-extrabold text-[var(--foreground)]">Total Nota Baru</span>
                  <span className="text-base font-black font-mono text-[var(--accent)] num-tabular">
                    {formatRupiah(newTotal)}
                  </span>
                </div>
              </div>
            </Modal.Body>

            <Modal.Footer className="!mt-0 px-4 sm:px-5 pt-3 pb-safe border-t border-[var(--border)] bg-[var(--overlay)] grid grid-cols-2 gap-2 shrink-0">
              <Button
                type="button"
                fullWidth
                variant="outline"
                onPress={onClose}
                isDisabled={isSaving}
                className="min-h-[46px] rounded-xl text-xs sm:text-sm font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--foreground)]"
              >
                Batal
              </Button>
              <Button
                type="submit"
                fullWidth
                variant="primary"
                isDisabled={isSaving}
                className="min-h-[46px] rounded-xl text-xs sm:text-sm font-extrabold"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Menyimpan...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Simpan Perubahan</span>
                  </>
                )}
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
