/**
 * @fileoverview Tests for list cursors: the round trip, what a token holds, every token that is refused, and the cutting of a page.
 * @module tests/tools/cursor.test
 */

import { describe, expect, it } from 'vitest';
import { hubCursor, offsetCursor, pageRows } from '@/mcp-server/tools/cursor.js';

/** A Hub token as recorded, with every kind of character one can hold. */
const HUB_TOKEN = 'eyIkb3IiOlt7ImRvd25sb2FkcyI6MTQ5NjMxNywiX2lkIjp7+/-_fX1dfQ==';
const TOOL = 'hfhub_search_models';
const ARGS = { query: 'whisper', sort: 'downloads' };

const decode = (token: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(token, 'base64url').toString());
const encode = (value: unknown): string =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

/** A valid token with some of its fields replaced. */
const forged = (fields: object, token = hubCursor(TOOL, ARGS).write(HUB_TOKEN)): string =>
  encode({ ...decode(token), ...fields });

const refused = { ok: false, message: expect.stringMatching(/\S/) };

describe('hubCursor', () => {
  it('starts at the first page without a cursor', () => {
    expect(hubCursor(TOOL, ARGS).read(undefined)).toEqual({ ok: true, value: undefined });
  });

  it('reads back the Hub token it wrote', () => {
    const token = hubCursor(TOOL, ARGS).write(HUB_TOKEN);
    expect(hubCursor(TOOL, { ...ARGS }).read(token)).toEqual({ ok: true, value: HUB_TOKEN });
  });

  it('writes base64url JSON holding a version, a query hash, and the Hub token alone', () => {
    const token = hubCursor(TOOL, ARGS).write(HUB_TOKEN);
    expect(token).toMatch(/^[\w-]+$/);
    expect(decode(token)).toStrictEqual({
      v: 1,
      q: expect.stringMatching(/^[0-9a-f]{16}$/),
      c: HUB_TOKEN,
    });
  });

  it('takes an argument that is undefined for one that is missing', () => {
    const token = hubCursor(TOOL, { ...ARGS, author: undefined }).write(HUB_TOKEN);
    expect(hubCursor(TOOL, ARGS).read(token)).toEqual({ ok: true, value: HUB_TOKEN });
  });

  it.each([
    ['a changed argument', TOOL, { ...ARGS, query: 'turbo' }],
    ['an added argument', TOOL, { ...ARGS, author: 'openai' }],
    ['a dropped argument', TOOL, { sort: 'downloads' }],
    ['a value moved to another argument', TOOL, { author: 'whisper', sort: 'downloads' }],
    ['another tool', 'hfhub_search_datasets', ARGS],
  ])('refuses its own token under %s', (_case, tool, args) => {
    const token = hubCursor(TOOL, ARGS).write(HUB_TOKEN);
    expect(hubCursor(tool, args).read(token)).toEqual(refused);
  });

  it('tells apart tag lists that join to the same text', () => {
    const token = hubCursor(TOOL, { tags: ['a', 'b,c'] }).write(HUB_TOKEN);
    expect(hubCursor(TOOL, { tags: ['a,b', 'c'] }).read(token)).toEqual(refused);
  });

  it.each([
    ['text that is not base64url', '!!! not a cursor !!!'],
    ['base64url that is not JSON', encode('not json')],
    ['a cut token', hubCursor(TOOL, ARGS).write(HUB_TOKEN).slice(0, -12)],
    ['a bare Hub token', HUB_TOKEN],
    ['JSON null', encode('null')],
    ['a JSON list', encode([1])],
    ['an empty object', encode({})],
    ['a later version', forged({ v: 2 })],
    ['no version', forged({ v: undefined })],
    ['no hash', forged({ q: undefined })],
    ['another hash', forged({ q: '0000000000000000' })],
    ['no position', forged({ c: undefined })],
    ['a row offset in place of a Hub token', forged({ c: undefined, o: 25 })],
    ['an empty Hub token', forged({ c: '' })],
    ['a Hub token that is not text', forged({ c: 5 })],
    ['a URL', forged({ c: 'https://huggingface.co/api/models?cursor=abc' })],
    ['a line break in the Hub token', forged({ c: 'abc\n' })],
    ['a query string in the Hub token', forged({ c: 'abc&limit=5000' })],
    ['a Hub token over 4,096 characters', forged({ c: 'a'.repeat(4_097) })],
  ])('refuses %s', (_case, token) => {
    expect(hubCursor(TOOL, ARGS).read(token)).toEqual(refused);
  });

  it('takes a Hub token of 4,096 characters', () => {
    const longest = 'a'.repeat(4_096);
    expect(hubCursor(TOOL, ARGS).read(forged({ c: longest }))).toEqual({
      ok: true,
      value: longest,
    });
  });
});

describe('offsetCursor', () => {
  const cursors = offsetCursor('hfhub_list_refs', { repo_id: 'a/b' });

  it.each([0, 25, 8_325])('reads back row offset %i', (offset) => {
    const token = cursors.write(offset);
    expect(decode(token)).toMatchObject({ v: 1, o: offset });
    expect(cursors.read(token)).toEqual({ ok: true, value: offset });
  });

  it('refuses the token of another list', () => {
    const other = offsetCursor('hfhub_list_refs', { repo_id: 'a/c' });
    expect(cursors.read(other.write(25))).toEqual(refused);
  });

  it.each([
    ['a negative offset', { o: -1 }],
    ['a fraction', { o: 1.5 }],
    ['an offset sent as text', { o: '25' }],
    ['a Hub token in place of an offset', { o: undefined, c: 'abc' }],
  ])('refuses %s', (_case, fields) => {
    expect(cursors.read(forged(fields, cursors.write(25)))).toEqual(refused);
  });
});

describe('pageRows', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'];

  it.each([
    ['the first page', 0, 2, { rows: ['a', 'b'], nextOffset: 2 }],
    ['a middle page', 2, 2, { rows: ['c', 'd'], nextOffset: 4 }],
    ['a short last page', 4, 2, { rows: ['e'] }],
    ['a full last page', 3, 2, { rows: ['d', 'e'] }],
    ['the whole list', 0, 5, { rows }],
    ['a limit past the end', 0, 100, { rows }],
    ['an offset at the end', 5, 2, { rows: [] }],
    ['an offset past the end', 50, 2, { rows: [] }],
  ])('cuts %s', (_case, offset, limit, page) => {
    expect(pageRows(rows, offset, limit)).toStrictEqual(page);
  });

  it('gives every row once when each page starts at the last nextOffset', () => {
    const read: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page: ReturnType<typeof pageRows<string>> = pageRows(rows, offset, 2);
      read.push(...page.rows);
      offset = page.nextOffset;
    }
    expect(read).toEqual(rows);
  });

  it('cuts an empty list', () => {
    expect(pageRows([], 0, 25)).toStrictEqual({ rows: [] });
  });
});
