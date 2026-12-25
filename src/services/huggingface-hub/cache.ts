/**
 * @fileoverview In-process sharing of what the Hub returned: a cache with a time limit and a byte budget, a way for several callers to wait on one load, and a copy of one published list that is refreshed daily.
 * @module services/huggingface-hub/cache
 */

import { McpError, timeout } from '@cyanheads/mcp-ts-core/errors';
import { requestContextService } from '@cyanheads/mcp-ts-core/utils';
import type { HubScope } from './http.js';

const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;

interface Entry {
  /** Epoch milliseconds. */
  expiresAt: number;
  /** See {@link bytesHeldBy}. */
  sizeBytes: number;
  value: unknown;
}

/** About what a value takes in memory: 2 bytes for each UTF-16 unit of text, since an engine stores a string that way once one character is outside Latin-1, and 8 for each field or element. */
function bytesHeldBy(value: unknown): number {
  if (typeof value === 'string') return value.length * 2;
  if (typeof value !== 'object' || value === null) return 0;
  let bytes = 0;
  for (const item of Object.values(value)) bytes += 8 + bytesHeldBy(item);
  return bytes;
}

/** Keeps public Hub answers by request URL, dropping the least recently used first. */
export class ResponseCache {
  /** Least recently used first. */
  readonly #entries = new Map<string, Entry>();
  #totalBytes = 0;

  /**
   * The value kept under `url`, or the one `load` returns. A failed load is not kept, and neither is a value that takes over 4 MiB.
   *
   * @param url - The request's full URL. One URL is always read into one type, which is what makes `T` safe.
   */
  async getOrLoad<T>(url: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const kept = this.#entries.get(url);
    if (kept && kept.expiresAt > Date.now()) {
      this.#entries.delete(url);
      this.#entries.set(url, kept);
      return kept.value as T;
    }
    const value = await load();
    this.#keep(url, { expiresAt: Date.now() + ttlMs, sizeBytes: bytesHeldBy(value), value });
    return value;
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

const COPY_TTL_MS = 24 * 60 * 60 * 1_000;
const COPY_LOAD_TIMEOUT_MS = 15_000;

/** A value as it was read. */
interface Read<T> {
  /** Epoch milliseconds. */
  fetchedAt: number;
  value: T;
}

/** A value from a {@link DailyCopy}. */
export interface Copy<T> extends Read<T> {
  /** True when the value is over a day old and could not be refreshed. */
  isStale: boolean;
}

interface DailyCopyOptions<T> {
  /** Reads the value. Runs on a clock and in a log context of its own, since it belongs to every caller that waits for it. */
  load: (scope: HubScope) => Promise<T>;
  /** Names the load in errors and logs. */
  operation: string;
  /** Wait after a failed load before the next one, while an old copy is served. */
  retryWaitMs: number;
  /** Whether that wait also holds without a copy, so that the calls in it fail at once. */
  waitsWithoutCopy?: boolean;
}

/** Whether a caller ran out of time, and is not one that left. */
const isOutOfTime = ({ reason }: AbortSignal): boolean =>
  reason instanceof Error && reason.name === 'TimeoutError';

/** Something the Hub publishes once for everyone: loaded on first use, kept for a day outside the cache's budget, and served old while it cannot be refreshed. */
export class DailyCopy<T> {
  #failure: unknown;
  #loading: Promise<Read<T>> | undefined;
  /** Epoch milliseconds. Before this, nothing is loaded. */
  #nextLoadAt = 0;
  readonly #options: DailyCopyOptions<T>;
  #read: Read<T> | undefined;

  constructor(options: DailyCopyOptions<T>) {
    this.#options = options;
  }

  /**
   * The value, from memory while it is under a day old. Callers that arrive during a load share it, and one that leaves takes nothing from the others.
   *
   * @param signal - Withdraws this caller. One that ran out of time still gets an old copy.
   * @throws What the load threw, when there is no copy to serve in its place.
   */
  async get(signal: AbortSignal): Promise<Copy<T>> {
    const read = await this.#current(signal);
    return { ...read, isStale: Date.now() - read.fetchedAt >= COPY_TTL_MS };
  }

  async #current(signal: AbortSignal): Promise<Read<T>> {
    if (Date.now() < this.#nextLoadAt) {
      if (this.#read) return this.#read;
      if (this.#options.waitsWithoutCopy) throw this.#failure;
    }
    try {
      return await joinLoad(() => {
        this.#loading ??= this.#load();
        return this.#loading;
      }, signal);
    } catch (error) {
      const isServed = signal.aborted ? isOutOfTime(signal) : error instanceof McpError;
      if (this.#read && isServed) return this.#read;
      throw error;
    }
  }

  async #load(): Promise<Read<T>> {
    const { load, operation, retryWaitMs } = this.#options;
    const clock = new AbortController();
    const timer = setTimeout(() => clock.abort(), COPY_LOAD_TIMEOUT_MS);
    try {
      const value = await load({
        ...requestContextService.createRequestContext({ operation }),
        signal: clock.signal,
      });
      const read = { fetchedAt: Date.now(), value };
      this.#read = read;
      this.#nextLoadAt = read.fetchedAt + COPY_TTL_MS;
      return read;
    } catch (error) {
      this.#nextLoadAt = Date.now() + retryWaitMs;
      this.#failure = clock.signal.aborted
        ? timeout(`Hugging Face did not return the ${operation} in time.`, undefined, {
            cause: error,
          })
        : error;
      throw this.#failure;
    } finally {
      clearTimeout(timer);
      this.#loading = undefined;
    }
  }
}
