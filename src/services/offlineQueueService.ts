import { TransactionReceipt } from '../types';

export interface OfflineQueuedTransaction {
  id: string;
  receipt: TransactionReceipt;
  queuedAt: number;
  attempts: number;
  lastError?: string;
  status: 'PENDING' | 'SYNCING' | 'FAILED';
}

const STORAGE_KEY = 'ortukill_offline_tx_queue_v1';
const QUEUE_EVENT = 'ortukill:offline-queue-changed';

function emitQueueChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(QUEUE_EVENT));
  }
}

export class OfflineQueueService {
  static getQueue(): OfflineQueuedTransaction[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private static saveQueue(queue: OfflineQueuedTransaction[]): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
      emitQueueChange();
    } catch (err) {
      console.warn('Gagal menyimpan antrian offline:', err);
    }
  }

  static getPendingIds(): Set<string> {
    return new Set(this.getQueue().map((item) => String(item.id || '').trim()));
  }

  static enqueueTransaction(receipt: TransactionReceipt, errorMessage?: string): OfflineQueuedTransaction[] {
    const queue = this.getQueue();
    const id = String(receipt.id || '').trim();
    if (!id) return queue;

    const existingIdx = queue.findIndex((item) => item.id === id);
    if (existingIdx !== -1) {
      const updated = [...queue];
      updated[existingIdx] = {
        ...updated[existingIdx],
        receipt,
        lastError: errorMessage || updated[existingIdx].lastError,
        status: 'PENDING',
      };
      this.saveQueue(updated);
      return updated;
    }

    const next: OfflineQueuedTransaction[] = [
      ...queue,
      {
        id,
        receipt,
        queuedAt: Date.now(),
        attempts: 0,
        lastError: errorMessage,
        status: 'PENDING',
      },
    ];
    this.saveQueue(next);
    return next;
  }

  static markStatus(
    id: string,
    status: OfflineQueuedTransaction['status'],
    lastError?: string,
    incrementAttempt = false
  ): void {
    const queue = this.getQueue();
    const idx = queue.findIndex((item) => item.id === id);
    if (idx === -1) return;
    queue[idx] = {
      ...queue[idx],
      status,
      lastError,
      attempts: incrementAttempt ? queue[idx].attempts + 1 : queue[idx].attempts,
    };
    this.saveQueue(queue);
  }

  static remove(id: string): void {
    const clean = String(id || '').trim();
    const queue = this.getQueue();
    const next = queue.filter((item) => item.id !== clean);
    if (next.length !== queue.length) {
      this.saveQueue(next);
    }
  }

  static clearAll(): void {
    this.saveQueue([]);
  }

  static subscribe(listener: () => void): () => void {
    if (typeof window === 'undefined') return () => {};
    window.addEventListener(QUEUE_EVENT, listener);
    window.addEventListener('storage', listener);
    return () => {
      window.removeEventListener(QUEUE_EVENT, listener);
      window.removeEventListener('storage', listener);
    };
  }
}
