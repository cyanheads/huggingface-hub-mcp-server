/**
 * @fileoverview The one place a handler catches: a read that adds to an answer and must not cost the caller the answer itself.
 * @module mcp-server/tools/optional-read
 */

/**
 * Time for a read that comes before or after the one the call is for, instead of beside it. Its wait for a slot and its retry count too. A search can take 15 seconds for its lists and 30 for its page, so with this it still answers within the 60 seconds that clients commonly wait.
 */
export const LATE_READ_BUDGET_MS = 5_000;

interface OptionalReadOptions {
  /** Longest the read may take. It is given up then, which counts as a failure. */
  budgetMs?: number | undefined;
  /** Whether a failure is the whole call's, and so is thrown. */
  isFatal?: (error: unknown) => boolean;
}

/**
 * What `read` returns, or undefined when it fails, which the caller then says in its notice.
 *
 * @param read - Gets the signal its requests have to follow, which aborts with the call and when the budget runs out.
 * @throws Whatever `read` throws once `signal` has aborted, since a cancelled call is not a failed read, and any failure that is fatal.
 */
export async function readOptional<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  { budgetMs, isFatal }: OptionalReadOptions = {},
): Promise<T | undefined> {
  const budget = new AbortController();
  const timer =
    budgetMs === undefined
      ? undefined
      : setTimeout(
          () => budget.abort(new DOMException(`Took over ${budgetMs} ms.`, 'TimeoutError')),
          budgetMs,
        );
  try {
    return await read(AbortSignal.any([signal, budget.signal]));
  } catch (error) {
    if (signal.aborted || isFatal?.(error)) throw error;
    return;
  } finally {
    clearTimeout(timer);
  }
}
