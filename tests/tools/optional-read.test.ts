/**
 * @fileoverview Tests for what becomes of a read that only adds to an answer: its value, its failure, a cancelled call, and the time it is given.
 * @module tests/tools/optional-read.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATE_READ_BUDGET_MS, readOptional } from '@/mcp-server/tools/optional-read.js';

const failure = new Error('The Hub is down.');
const fails = () => Promise.reject(failure);

describe('readOptional', () => {
  it.each([[{ size: 1 }], [0], [false], [null]])('gives the value %j', async (value) => {
    expect(await readOptional(() => Promise.resolve(value), new AbortController().signal)).toBe(
      value,
    );
  });

  it('gives undefined for a failure, thrown at once or later', async () => {
    const { signal } = new AbortController();
    expect(await readOptional(fails, signal)).toBeUndefined();
    const throws = () => {
      throw failure;
    };
    expect(await readOptional(throws, signal)).toBeUndefined();
  });

  it('throws the failure of a call that was cancelled', async () => {
    const caller = new AbortController();
    const pending = readOptional(async () => {
      caller.abort();
      return await fails();
    }, caller.signal);
    await expect(pending).rejects.toBe(failure);
  });

  it('gives a value that arrived although the call was cancelled', async () => {
    expect(await readOptional(() => Promise.resolve(1), AbortSignal.abort())).toBe(1);
  });

  it('throws a failure that is fatal, and no other', async () => {
    const { signal } = new AbortController();
    const isFatal = (error: unknown) => error === failure;
    await expect(readOptional(fails, signal, { isFatal })).rejects.toBe(failure);
    const failsOtherwise = () => Promise.reject(new Error('Something else.'));
    expect(await readOptional(failsOtherwise, signal, { isFatal })).toBeUndefined();
  });
});

describe('the budget of readOptional', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A read that lasts until its signal aborts, and that signal. */
  function endless() {
    const seen: { signal?: AbortSignal } = {};
    const read = (signal: AbortSignal) => {
      seen.signal = signal;
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
    return { read, seen };
  }

  /** What a promise came to, and undefined while it is pending. */
  function watch(promise: Promise<unknown>) {
    const outcome: { value?: unknown } = {};
    promise.then(
      (value) => Object.assign(outcome, { value: value ?? 'nothing' }),
      (error: unknown) => Object.assign(outcome, { value: error }),
    );
    return outcome;
  }

  it('is 5 seconds for a read that comes before or after another', () => {
    expect(LATE_READ_BUDGET_MS).toBe(5_000);
  });

  it('ends the read when it runs out, with a reason that names a timeout, and counts as a failure', async () => {
    const { read, seen } = endless();
    const outcome = watch(readOptional(read, new AbortController().signal, { budgetMs: 700 }));
    await vi.advanceTimersByTimeAsync(699);
    expect(outcome).toEqual({});
    expect(seen.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ value: 'nothing' });
    expect(seen.signal?.reason).toMatchObject({ name: 'TimeoutError' });
  });

  it('does not end a read without one', async () => {
    const { read, seen } = endless();
    const outcome = watch(readOptional(read, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(outcome).toEqual({});
    expect(seen.signal?.aborted).toBe(false);
  });

  it('gives way to a cancelled call, whose reason is thrown', async () => {
    const caller = new AbortController();
    const { read } = endless();
    const outcome = watch(readOptional(read, caller.signal, { budgetMs: 700 }));
    await vi.advanceTimersByTimeAsync(100);
    caller.abort(failure);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toEqual({ value: failure });
  });

  it('leaves no timer behind once the read has ended', async () => {
    const { signal } = new AbortController();
    await readOptional(() => Promise.resolve(1), signal, { budgetMs: 700 });
    await readOptional(fails, signal, { budgetMs: 700 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
