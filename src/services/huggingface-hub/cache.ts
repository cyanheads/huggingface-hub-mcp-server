/**
 * @fileoverview In-process sharing of what the Hub returned: a cache with a time limit and a byte budget, and a way for several callers to wait on one load.
 * @module services/huggingface-hub/cache
 */

const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;

/** A value and the size of the response body it was read from. */
export interface Loaded<T> {
  sizeBytes: number;
  value: T;
}

interface Entry extends Loaded<unknown> {
  /** Epoch milliseconds. */
  expiresAt: number;
}

/** Keeps public Hub answers by request URL, dropping the least recently used first. */
export class ResponseCache {
  /** Least recently used first. */
  readonly #entries = new Map<string, Entry>();
  #totalBytes = 0;

  /**
   * The value kept under `url`, or the one `load` returns. A failed load is not kept, and neither is an answer over 4 MiB.
   *
   * @param url - The request's full URL. One URL is always read into one type, which is what makes `T` safe.
   */
  async getOrLoad<T>(url: string, ttlMs: number, load: () => Promise<Loaded<T>>): Promise<T> {
    const kept = this.#entries.get(url);
    if (kept && kept.expiresAt > Date.now()) {
      this.#entries.delete(url);
      this.#entries.set(url, kept);
      return kept.value as T;
    }
    const loaded = await load();
    this.#keep(url, { ...loaded, expiresAt: Date.now() + ttlMs });
    return loaded.value;
  }

  clear(): void {
    this.#entries.clear();
    this.#totalBytes = 0;
  }

  #keep(url: string, entry: Entry): void {
    this.#drop(url);
    if (entry.sizeBytes > MAX_ENTRY_BYTES) return;
    this.#entries.set(url, entry);
    this.#totalBytes += entry.sizeBytes;

    // Expired entries go too, since thousands of tiny ones would never reach the byte budget.
    for (const [oldestUrl, oldest] of this.#entries) {
      if (this.#totalBytes <= MAX_TOTAL_BYTES && oldest.expiresAt > Date.now()) break;
      this.#drop(oldestUrl);
    }
  }

  #drop(url: string): void {
    this.#totalBytes -= this.#entries.get(url)?.sizeBytes ?? 0;
    this.#entries.delete(url);
  }
}

/**
 * Waits on a load that several callers share. When `signal` aborts, this caller alone stops waiting, with the signal's own reason; the load goes on for the others.
 *
 * @param join - Starts the load or returns the one under way. Not called when `signal` has already aborted.
 */
export async function joinLoad<T>(join: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([join(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
