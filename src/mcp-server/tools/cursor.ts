/**
 * @fileoverview The `next_cursor` tokens of the list tools. A token is bound to the call that issued it, because the Hub accepts a cursor sent with another query and answers with the wrong rows or a misleading error.
 * @module mcp-server/tools/cursor
 */

import { createHash } from 'node:crypto';
import { z } from '@cyanheads/mcp-ts-core';

const CursorStateSchema = z.object({
  v: z.literal(1),
  /** First 16 hex digits of SHA-256 over the tool name and its normalized arguments. */
  q: z.string(),
  /** The Hub's own cursor token (searches and files). */
  c: z
    .string()
    .regex(/^[A-Za-z0-9+/=_-]{1,4096}$/)
    .optional(),
  /** Row offset (refs and vocabulary). */
  o: z.number().int().min(0).optional(),
});
type CursorState = z.infer<typeof CursorStateSchema>;

/** Where a list continues, or why the caller's cursor cannot say. The value is undefined on the first page. */
export type CursorPosition<T> = { ok: true; value: T | undefined } | { message: string; ok: false };

/** Reads and writes the cursors of one call. */
export interface CallCursor<T> {
  /** Reads the caller's `cursor` input. The handler turns a failure into `invalid_cursor`. */
  read(cursor: string | undefined): CursorPosition<T>;
  /** The `next_cursor` for the page that starts at `position`. */
  write(position: T): string;
}

function decode(cursor: string): CursorState | undefined {
  try {
    const json: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    return CursorStateSchema.safeParse(json).data;
  } catch {
    return;
  }
}

function callCursor<K extends 'c' | 'o'>(
  key: K,
  tool: string,
  args: object,
): CallCursor<NonNullable<CursorState[K]>> {
  const q = createHash('sha256')
    .update(JSON.stringify([tool, args]))
    .digest('hex')
    .slice(0, 16);
  return {
    read(cursor) {
      if (cursor === undefined) return { ok: true, value: undefined };
      const state = decode(cursor);
      const position = state?.[key];
      if (!state || position === undefined) {
        return { ok: false, message: 'cursor is not a next_cursor value this tool returned.' };
      }
      return state.q === q
        ? { ok: true, value: position }
        : { ok: false, message: 'cursor was returned for different arguments.' };
    },
    write: (position) =>
      Buffer.from(JSON.stringify({ v: 1, q, [key]: position })).toString('base64url'),
  };
}

/**
 * Cursors of a list the Hub pages itself: the searches and file listings.
 *
 * @param args - The call's arguments after normalization, without `limit` or the cursor. A page may change its size, so `limit` must stay out.
 */
export const hubCursor = (tool: string, args: object): CallCursor<string> =>
  callCursor('c', tool, args);

/**
 * Cursors of a list the Hub returns whole and this server pages: refs and vocabularies. A position is a row offset.
 *
 * @param args - As for {@link hubCursor}.
 */
export const offsetCursor = (tool: string, args: object): CallCursor<number> =>
  callCursor('o', tool, args);

/** Cuts one page out of a whole list. `nextOffset` is present only while rows remain. */
export function pageRows<T>(
  rows: readonly T[],
  offset: number,
  limit: number,
): { nextOffset?: number; rows: T[] } {
  const end = offset + limit;
  return { rows: rows.slice(offset, end), ...(end < rows.length && { nextOffset: end }) };
}
