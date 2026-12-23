import React, { useState } from 'react';
import { Button, Modal } from '@heroui/react';
import { Download, Share, PlusSquare, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../utils/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'row' | 'compact';
  onAfterAction?: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'row',
  onAfterAction,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  const handleInstallClick = async () => {
    if (isInstallable) {
      await install();
      onAfterAction?.();
      return;
    }
    if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  if (!isInstallable && !isIOS) {
    return null;
  }

  return (
    <>
      {variant === 'compact' ? (
        <Button
          size="sm"
          variant="outline"
          onPress={() => void handleInstallClick()}
          className="h-10 min-h-[40px] px-3 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[var(--accent)] text-xs font-bold gap-1.5"
        >
          <Download className="w-3.5 h-3.5 m-0 shrink-0" />
          <span>{isIOS ? 'Pasang iOS' : 'Pasang App'}</span>
        </Button>
      ) : (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="w-full min-h-[56px] flex items-center justify-between gap-3 p-3.5 rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] hover:opacity-95 transition-opacity active:scale-[0.98] text-left cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shrink-0">
              {isIOS ? <Smartphone className="w-5 h-5" /> : <Download className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-[var(--foreground)] truncate">
                {isIOS ? 'Pasang ke Layar Utama iPhone' : 'Pasang Aplikasi ORTUKILL'}
              </p>
              <p className="text-xs text-[var(--muted)] truncate">
                {isIOS
                  ? 'Akses cepat seperti aplikasi asli & dukung offline'
                  : 'Buka layar penuh tanpa browser & tetap jalan saat offline'}
              </p>
            </div>
          </div>
        </button>
      )}

      <Modal.Backdrop
        isOpen={showIOSGuide}
        onOpenChange={(open) => {
          if (!open) setShowIOSGuide(false);
        }}
        variant="opaque"
        className="z-[100040]"
      >
        <Modal.Container placement="auto" size="sm" className="p-0 sm:p-4">
          <Modal.Dialog
            aria-label="Cara Pasang di iPhone atau iPad"
            className="relative p-0 gap-0 w-full bg-[var(--overlay)] text-[var(--overlay-foreground)] rounded-t-3xl sm:rounded-2xl border-t sm:border border-[var(--border)] shadow-2xl overflow-hidden"
          >
            <div className="w-10 h-1 rounded-full bg-[var(--separator)] mx-auto mt-2.5 sm:hidden shrink-0" />
            <Modal.Header className="px-4 pt-2.5 sm:pt-4 pb-3 border-b border-[var(--border)] bg-[var(--surface-secondary)] flex-row items-center justify-between gap-2">
              <Modal.Heading className="text-sm font-extrabold text-[var(--foreground)]">
                Pasang ORTUKILL di iPhone
              </Modal.Heading>
              <Button
                isIconOnly
                size="sm"
                variant="outline"
                onPress={() => setShowIOSGuide(false)}
                aria-label="Tutup panduan instalasi"
                className="w-9 h-9 min-w-[36px] min-h-[36px] p-0 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[var(--muted)]"
              >
                <X className="w-4 h-4 m-0" />
              </Button>
            </Modal.Header>
            <Modal.Body className="!mt-0 p-4 space-y-3 text-xs text-[var(--foreground)]">
              <div className="flex items-start gap-3 p-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)]">
                <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                  <Share className="w-4 h-4" />
                </div>
                <div>
                  <p className="font-bold">1. Ketuk tombol Bagikan (Share)</p>
                  <p className="text-[var(--muted)] mt-0.5">
                    Ada di bagian bawah toolbar Safari (ikon kotak dengan panah ke atas).
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3 p-3 rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)]">
                <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                  <PlusSquare className="w-4 h-4" />
                </div>
                <div>
                  <p className="font-bold">2. Pilih &ldquo;Add to Home Screen&rdquo;</p>
                  <p className="text-[var(--muted)] mt-0.5">
                    Gulir ke bawah lalu ketuk Tambah ke Layar Utama dan konfirmasi Tambah.
                  </p>
                </div>
              </div>
            </Modal.Body>
            <Modal.Footer className="!mt-0 px-4 py-3 border-t border-[var(--border)] bg-[var(--surface-secondary)] pb-safe">
              <Button
                fullWidth
                variant="primary"
                onPress={() => setShowIOSGuide(false)}
                className="h-11 min-h-[44px] rounded-xl font-bold text-xs"
              >
                Mengerti
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
};
