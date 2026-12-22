/**
 * @fileoverview Tests for the in-process response cache (lifetimes, the size limits, which entry goes first) and for waiting on a load that several callers share.
 * @module tests/services/huggingface-hub/cache.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinLoad, ResponseCache } from '@/services/huggingface-hub/cache.js';

const TTL_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ResponseCache', () => {
  /** Reads a key whose loader returns `value` when the cache has nothing, and says whether it had to load. */
  async function read(
    cache: ResponseCache,
    url: string,
    { ttlMs = TTL_MS, value = `value of ${url}` as unknown } = {},
  ): Promise<{ loaded: boolean; value: unknown }> {
    let loaded = false;
    const result = await cache.getOrLoad(url, ttlMs, async () => {
      loaded = true;
      return value;
    });
    return { loaded, value: result };
  }

  it('loads a value once and then answers from memory', async () => {
    const cache = new ResponseCache();
    expect(await read(cache, 'a', { value: 'first' })).toEqual({ loaded: true, value: 'first' });
    expect(await read(cache, 'a', { value: 'second' })).toEqual({ loaded: false, value: 'first' });
  });

  it('keeps each URL apart, down to one query parameter', async () => {
    const cache = new ResponseCache();
    await read(cache, 'https://huggingface.co/api/models?limit=1');
    expect(await read(cache, 'https://huggingface.co/api/models?limit=2')).toEqual({
      loaded: true,
      value: 'value of https://huggingface.co/api/models?limit=2',
    });
  });

  it('answers until the last millisecond of the lifetime and loads again at its end', async () => {
    const cache = new ResponseCache();
    await read(cache, 'a', { value: 'first' });
    vi.advanceTimersByTime(TTL_MS - 1);
    expect(await read(cache, 'a', { value: 'second' })).toEqual({ loaded: false, value: 'first' });
    vi.advanceTimersByTime(1);
    expect(await read(cache, 'a', { value: 'second' })).toEqual({ loaded: true, value: 'second' });
  });

  it('does not extend a lifetime when a value is read', async () => {
    const cache = new ResponseCache();
    await read(cache, 'a');
    vi.advanceTimersByTime(TTL_MS / 2);
    await read(cache, 'a');
    vi.advanceTimersByTime(TTL_MS / 2);
    expect((await read(cache, 'a')).loaded).toBe(true);
  });

  it('gives each entry the lifetime it was stored with', async () => {
    const cache = new ResponseCache();
    await read(cache, 'listing', { ttlMs: 60_000 });
    await read(cache, 'record', { ttlMs: 300_000 });
    vi.advanceTimersByTime(60_000);
    expect((await read(cache, 'record')).loaded).toBe(false);
    expect((await read(cache, 'listing')).loaded).toBe(true);
  });

  it('passes a failed load on and does not keep it', async () => {
    const cache = new ResponseCache();
    const failure = new Error('refused');
    await expect(cache.getOrLoad('a', TTL_MS, () => Promise.reject(failure))).rejects.toBe(failure);
    expect((await read(cache, 'a')).loaded).toBe(true);
  });

  it('forgets everything when cleared', async () => {
    const cache = new ResponseCache();
    await read(cache, 'a');
    await read(cache, 'b');
    cache.clear();
    expect((await read(cache, 'a')).loaded).toBe(true);
    expect((await read(cache, 'b')).loaded).toBe(true);
  });

  /** One entry may take 4 MiB and all of them 64 MiB, at 2 bytes for each character of text. */
  describe('size limits', () => {
    /** Text that takes `megabytes` million bytes in memory. */
    const textOf = (megabytes: number): string => 'x'.repeat((megabytes * 1_000_000) / 2);
    const LARGEST_KEPT = textOf(4);
    const TOO_LARGE = 'x'.repeat(2_097_153);

    it('keeps a text of 4 MiB, which is 2,097,152 characters', async () => {
      const cache = new ResponseCache();
      await read(cache, 'a', { value: 'x'.repeat(2_097_152) });
      expect((await read(cache, 'a')).loaded).toBe(false);
    });

    it('returns a longer one without keeping it', async () => {
      const cache = new ResponseCache();
      expect(await read(cache, 'a', { value: TOO_LARGE })).toEqual({
        loaded: true,
        value: TOO_LARGE,
      });
      expect((await read(cache, 'a')).loaded).toBe(true);
    });

    it.each<[string, unknown, boolean]>([
      ['text below lists and objects', { rows: [{ tags: ['a', LARGEST_KEPT] }] }, true],
      ['too much text below lists and objects', { rows: [{ tags: ['a', TOO_LARGE] }] }, false],
      ['texts that are too much together', { rows: [textOf(2), { path: textOf(3) }] }, false],
      ['half a million numbers', Array.from({ length: 500_000 }, (_, index) => index), true],
      ['more numbers than that', Array.from({ length: 525_000 }, (_, index) => index), false],
      ['an empty page', { rows: [] }, true],
      ['null', null, true],
    ])('counts %s', async (_case, value, isKept) => {
      const cache = new ResponseCache();
      await read(cache, 'a', { value });
      expect((await read(cache, 'a')).loaded).toBe(!isKept);
    });

    /** Sixteen entries of 4 MB: all that the cache holds. */
    async function fill(cache: ResponseCache): Promise<string[]> {
      const urls = Array.from({ length: 16 }, (_, index) => `full-${index}`);
      for (const url of urls) await read(cache, url, { value: LARGEST_KEPT });
      return urls;
    }

    /** The keys the cache still has. A missing one is answered with a value too large to keep, so looking changes nothing. */
    async function keptOf(cache: ResponseCache, urls: string[]): Promise<string[]> {
      const kept: string[] = [];
      for (const url of urls) {
        if (!(await read(cache, url, { value: TOO_LARGE })).loaded) kept.push(url);
      }
      return kept;
    }

    it('holds 64 MB in total', async () => {
      const cache = new ResponseCache();
      const urls = await fill(cache);
      expect(await keptOf(cache, urls)).toEqual(urls);
    });

    it('drops the oldest entry when another one no longer fits', async () => {
      const cache = new ResponseCache();
      const urls = await fill(cache);
      await read(cache, 'one more', { value: LARGEST_KEPT });
      expect(await keptOf(cache, [...urls, 'one more'])).toEqual([...urls.slice(1), 'one more']);
    });

    it('drops the entry that was read least recently, not the one stored first', async () => {
      const cache = new ResponseCache();
      const urls = await fill(cache);
      await read(cache, 'full-0');
      await read(cache, 'one more', { value: LARGEST_KEPT });
      expect(await keptOf(cache, urls)).toEqual(urls.filter((url) => url !== 'full-1'));
    });

    it('drops as many entries as the new one needs', async () => {
      const cache = new ResponseCache();
      await read(cache, 'small', { value: textOf(0.5) });
      const large = Array.from({ length: 15 }, (_, index) => `large-${index}`);
      for (const url of large) await read(cache, url, { value: LARGEST_KEPT });
      await read(cache, 'medium', { value: textOf(3.5) });
      // Without the small entry alone, 67.5 MB would remain.
      await read(cache, 'one more', { value: LARGEST_KEPT });
      expect(await keptOf(cache, ['small', ...large, 'medium', 'one more'])).toEqual([
        ...large.slice(1),
        'medium',
        'one more',
      ]);
    });

    it('stops counting an entry once a newer copy replaces it', async () => {
      const cache = new ResponseCache();
      await read(cache, 'short', { ttlMs: 1_000, value: LARGEST_KEPT });
      const others = Array.from({ length: 15 }, (_, index) => `other-${index}`);
      for (const url of others) await read(cache, url, { value: LARGEST_KEPT });
      vi.advanceTimersByTime(1_000);
      await read(cache, 'short', { value: LARGEST_KEPT });
      expect(await keptOf(cache, [...others, 'short'])).toEqual([...others, 'short']);
    });

    it('starts from zero after it was cleared', async () => {
      const cache = new ResponseCache();
      await fill(cache);
      cache.clear();
      const urls = await fill(cache);
      expect(await keptOf(cache, urls)).toEqual(urls);
    });
  });
});

describe('joinLoad', () => {
  /** A load under way that every caller joins. */
  function sharedLoad<T>() {
    const load = Promise.withResolvers<T>();
    return { ...load, join: () => load.promise };
  }

  it('gives every caller the value of the one load', async () => {
    const { join, resolve } = sharedLoad<string>();
    const callers = [
      joinLoad(join, new AbortController().signal),
      joinLoad(join, new AbortController().signal),
    ];
    resolve('shared');
    expect(await Promise.all(callers)).toEqual(['shared', 'shared']);
  });

  it('gives every caller the failure of the one load', async () => {
    const { join, reject } = sharedLoad<string>();
    const failure = new Error('refused');
    const callers = Promise.allSettled([
      joinLoad(join, new AbortController().signal),
      joinLoad(join, new AbortController().signal),
    ]);
    reject(failure);
    expect(await callers).toEqual([
      { reason: failure, status: 'rejected' },
      { reason: failure, status: 'rejected' },
    ]);
  });

  it('lets one caller leave, with its own reason, while the others get the value', async () => {
    const { join, resolve } = sharedLoad<string>();
    const leaving = new AbortController();
    const reason = new Error('the caller went away');
    const left = joinLoad(join, leaving.signal);
    const stayed = joinLoad(join, new AbortController().signal);
    leaving.abort(reason);
    await expect(left).rejects.toBe(reason);
    resolve('shared');
    expect(await stayed).toBe('shared');
  });

  it('starts nothing for a caller that has already left', async () => {
    const reason = new Error('the caller went away');
    const join = vi.fn(async () => 'never wanted');
    await expect(joinLoad(join, AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(join).not.toHaveBeenCalled();
  });

  it('stops listening to a signal once its call is over', async () => {
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    await joinLoad(async () => 'done', signal);
    await joinLoad(() => Promise.reject(new Error('refused')), signal).catch(() => undefined);
    expect(added).toHaveBeenCalledTimes(2);
    expect(removed.mock.calls.map(([, listener]) => listener)).toEqual(
      added.mock.calls.map(([, listener]) => listener),
    );
  });
});
