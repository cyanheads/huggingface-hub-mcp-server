/**
 * @fileoverview Runs a tool as a client would, against a real `HubService` whose only fake part is the global `fetch`, and reads both surfaces of the result.
 *
 * ```ts
 * const hub = useHub();
 * const { listRefs } = await hub.load(() => import('@/mcp-server/tools/definitions/list-refs.tool.js'));
 *
 * it('…', async () => {
 *   hub.answer('/api/models/a/b/refs', json(refs));
 *   const { content, data } = await callList(listRefs, { repo_type: 'model', repo_id: 'a/b' });
 *   expect(hub.requests()).toHaveLength(1);
 * });
 * ```
 *
 * - `useHub()` gives each test a new service, with empty caches and quotas. A request that nothing answers fails the test, and so does an answer that nothing asked for.
 * - `hub.load()` imports a tool with a configuration of its own; `{ clampLimits: false }` is strict mode. Both kinds can live in one file.
 * - `callTool()` returns a success and `failTool()` a failure, each through `runToolContract`. The wrong outcome throws and quotes what came back.
 * - `callList()` is `callTool()` for a list: it also reads `content[]` and checks that its cursor, notice, filters, sort, and total are those of `structuredContent`.
 * - `expectFailure()` checks a failure's code, reason, and recovery on both surfaces, and `shownAs()` gives the fields a row must have in `content[]`.
 * - `readMarkdown()` reads any other `content[]`, resolving escapes and code spans. It throws on Markdown that is live and should not be.
 * @module tests/helpers/tool-harness
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type AppConfig, parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core/tools';
import { afterEach, beforeEach, expect, vi } from 'vitest';

const HUB_ORIGIN = 'https://huggingface.co';
const HARDWARE_PATH = '/api/spaces/hardware';

/** One scripted answer. A function sees the request's URL and may decide by it; one that never answers has to end with the request's signal. */
export type Answer = Response | ((url: URL, signal: AbortSignal) => Promise<Response> | Response);

/** Published tag lists by the Hub's own name. A number answers that list with this HTTP status. */
export type TagLists = Readonly<Record<string, number | readonly object[]>>;

/** The scripted Hub of a test file. */
export interface FakeHub {
  /** Answers GETs of one path on the Hub, or of one full address without its query, one answer each, in order. */
  answer(path: string, ...answers: readonly Answer[]): void;
  /** Answers every request for the hardware list of Spaces, if any comes, with this body. */
  answerHardwareList(body: unknown): void;
  /** Answers every request for these tag lists of one repository type. */
  answerTagLists(repoType: 'dataset' | 'model', lists: TagLists): void;
  /** Imports a tool module at the top of a test file, with a service behind it in every test. */
  load<Module>(
    importTool: () => Promise<Module>,
    config?: { clampLimits?: boolean },
  ): Promise<Module>;
  /** The addresses requested so far in this test, tag lists left out. */
  requests(): URL[];
  /** The names of the tag lists requested so far in this test. */
  tagListRequests(): string[];
}

interface ServiceModule {
  disposeHubService(): void;
  initHubService(config: AppConfig): void;
}

const isTagListPath = (path: string): boolean => path.endsWith('-tags-by-type');

/** Sets up the scripted Hub for a test file. Call it once, outside any test. */
export function useHub(): FakeHub {
  const services: ServiceModule[] = [];
  const http = createFetchMock();
  /** Paths of the answers still to be asked for. */
  let waiting: string[] = [];

  beforeEach(() => {
    http.install();
    for (const service of services) {
      service.initHubService({ mcpServerVersion: '0.0.0-test' } as AppConfig);
    }
  });

  afterEach(() => {
    for (const service of services) service.disposeHubService();
    const unanswered = http.calls.filter(({ route }) => route === undefined);
    const unasked = waiting;
    waiting = [];
    http.reset();
    http.restore();
    expect(
      unanswered.map(({ request }) => request.url),
      'requests without a scripted answer',
    ).toEqual([]);
    expect(unasked, 'answers that nothing asked for').toEqual([]);
  });

  const urls = () => http.calls.map(({ request }) => new URL(request.url));
  const matches = (request: Request, address: string) => {
    const url = new URL(request.url);
    const { origin, pathname } = new URL(address, HUB_ORIGIN);
    return url.origin === origin && url.pathname === pathname;
  };

  return {
    answer(path, ...answers) {
      waiting.push(...answers.map(() => path));
      http.route(
        ...answers.map((answer) => ({
          method: 'GET',
          once: true,
          match: (request: Request) => matches(request, path),
          respond: (request: Request) => {
            waiting.splice(waiting.indexOf(path), 1);
            return answer instanceof Response
              ? answer
              : answer(new URL(request.url), request.signal);
          },
        })),
      );
    },

    answerHardwareList(body) {
      http.route({
        method: 'GET',
        match: (request) => matches(request, HARDWARE_PATH),
        respond: () => Response.json(body),
      });
    },

    answerTagLists(repoType, lists) {
      const nameOf = (request: Request) => new URL(request.url).searchParams.get('type') ?? '';
      http.route({
        method: 'GET',
        match: (request) =>
          matches(request, `/api/${repoType}s-tags-by-type`) && nameOf(request) in lists,
        respond: (request) => {
          const name = nameOf(request);
          const list = lists[name];
          return typeof list === 'number'
            ? new Response('', { status: list })
            : Response.json({ [name]: list });
        },
      });
    },

    async load(importTool, { clampLimits = true } = {}) {
      // The framework loads ./.env once per process. Loading it here keeps a developer's own file from refilling a variable cleared below.
      parseEnvConfig(z.object({}), {});
      vi.resetModules();
      vi.stubEnv('HF_TOKEN', undefined);
      vi.stubEnv('HFHUB_CLAMP_LIMITS', clampLimits ? undefined : 'false');
      try {
        const { getServerConfig } = await import('@/config/server-config.js');
        getServerConfig();
        services.push(await import('@/services/huggingface-hub/hub-service.js'));
        return await importTool();
      } finally {
        vi.unstubAllEnvs();
      }
    },

    requests: () => urls().filter(({ pathname }) => !isTagListPath(pathname)),
    tagListRequests: () =>
      urls()
        .filter(({ pathname }) => isTagListPath(pathname))
        .map(({ searchParams }) => searchParams.get('type') ?? ''),
  };
}

/** A 200 with a JSON body. With `nextCursor`, it has the `Link` header the Hub puts on every page but the last. */
export function json(body: unknown, { nextCursor }: { nextCursor?: string } = {}): Answer {
  return (url) => {
    if (nextCursor === undefined) return Response.json(body);
    const next = new URL(url);
    next.searchParams.set('cursor', nextCursor);
    return Response.json(body, { headers: { link: `<${next.href}>; rel="next"` } });
  };
}

/** The Hub's redirect from a former or re-cased name to `path`, with the query kept. */
export const movedTo =
  (path: string) =>
  ({ search }: URL): Response =>
    new Response(null, { status: 307, headers: { location: path + search } });

/** Never answers. Fails with the reason of the request's signal once that aborts, as `fetch` does. */
export const never = (_url: URL, signal: AbortSignal): Promise<Response> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

/** The Hub's 429 with the wait it names. */
export const quotaSpent = (seconds: number): Response =>
  new Response('', { status: 429, headers: { ratelimit: `"api";r=0;t=${seconds}` } });

/** The parameters a search's filters add to its request, as `name=value`, sorted. */
export const filtersOf = (url: URL | undefined): string[] =>
  [...(url?.searchParams ?? [])]
    .filter(([name]) => !['expand[]', 'limit', 'sort'].includes(name))
    .map((param) => param.join('='))
    .sort();

/** What `tools/list` advertises as a tool's input, as it is on the wire. */
export function advertisedInput(tool: AnyToolDefinition): {
  properties: Record<string, Record<string, unknown>>;
  [keyword: string]: unknown;
} {
  const schema = tool.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
  return JSON.parse(JSON.stringify(schema));
}

type Enrichment<Tool extends AnyToolDefinition> = NonNullable<Tool['enrichment']>;

/** A tool's output with its enrichment merged in. */
export type Data<Tool extends AnyToolDefinition> = z.infer<Tool['output']> &
  ([Enrichment<Tool>] extends [never] ? unknown : z.infer<z.ZodObject<Enrichment<Tool>>>);

/** Arguments as a client sends them, which the input schema has not seen. */
type Arguments = Readonly<Record<string, unknown>>;

const run = (tool: AnyToolDefinition, args: Arguments, signal: AbortSignal | undefined) =>
  runToolContract(tool, args as z.input<typeof tool.input>, {
    context: { ...(signal && { signal }) },
  });

const textBlocks = (content: Awaited<ReturnType<typeof run>>['content']): string[] =>
  content.map((block) => {
    if (block.type !== 'text') throw new Error(`Unexpected ${block.type} block.`);
    return block.text;
  });

/** Runs a call that must succeed. `blocks` holds the text of each `content[]` block. */
export async function callTool<Tool extends AnyToolDefinition>(
  tool: Tool,
  args: Arguments = {},
  { signal }: { signal?: AbortSignal } = {},
): Promise<{ blocks: string[]; data: Data<Tool> }> {
  const result = await run(tool, args, signal);
  const blocks = textBlocks(result.content);
  if (result.isError) throw new Error(`${tool.name} failed:\n${blocks.join('\n')}`);
  return { blocks, data: result.structuredContent as Data<Tool> };
}

/** The error a client receives, from `structuredContent.error`, and the text beside it. */
export interface ToolFailure {
  code: number;
  data: {
    reason?: string;
    recovery?: { hint: string };
    retryable?: boolean;
    retryAfter?: number;
  };
  message: string;
  text: string;
}

/** Runs a call that must fail. */
export async function failTool(
  tool: AnyToolDefinition,
  args: Arguments = {},
  { signal }: { signal?: AbortSignal } = {},
): Promise<ToolFailure> {
  const { content, isError, structuredContent } = await run(tool, args, signal);
  if (!isError) throw new Error(`${tool.name} succeeded: ${JSON.stringify(structuredContent)}`);
  const { error } = structuredContent as { error: Omit<ToolFailure, 'text'> };
  return { ...error, data: error.data ?? {}, text: textBlocks(content).join('\n') };
}

/** Checks a failure on both surfaces. `recovery` is the text docs/design.md gives for the reason. */
export function expectFailure(
  { code, data, text }: ToolFailure,
  expected: { code: number; reason: string; recovery: string },
): void {
  expect({ code, reason: data.reason, recovery: data.recovery?.hint }).toEqual(expected);
  const lines = readMarkdown(text).map((line) => line.text);
  expect(lines).toContain(`Recovery: ${expected.recovery}`);
  expect(lines.at(-1)).toContain(`reason ${expected.reason}`);
}

/** One line of text with every character that Markdown reads as syntax. */
export const HOSTILE_LINE =
  '`a` ``b`` [c](https://example.com) ![d](e) | **f:** *g* _h_ ~~i~~ \\j\\* <b>k</b> &amp; #';

/** {@link HOSTILE_LINE} with line breaks, each before something that opens a block. */
export const HOSTILE_TEXT = `${HOSTILE_LINE}\n# l\n\n- m\n> n\n1. o`;

/** Labeled values, as text with its markup resolved. A link reads as its URL. */
export type ShownFields = Record<string, string>;

/** One line of Markdown, hard breaks included, or one fenced block. */
export interface MarkdownLine {
  /** The code spans on the line, in order. */
  codes: string[];
  /** Each `**Label:** value` on the line. */
  fields: ShownFields;
  kind: 'fence' | 'heading' | 'item' | 'quote' | 'text';
  /** What the line says before its first field; the whole text of a fenced block. */
  text: string;
}

interface Token {
  kind: 'bar' | 'code' | 'link' | 'strong' | 'text';
  text: string;
}

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const LINE_MARKER = /^(?:(#{1,6})|(-)|(>)) /;
/** What would turn the start of a line into a block, had it not been escaped. */
const BLOCK_START =
  /^(?:#{1,6}(?:\s|$)|>|[-+](?:\s|$)|\d{1,9}[.)](?:\s|$)|=+\s*$|-+\s*$|`{3,}[^`]*$|~{3})/;

/** Reads inline Markdown from `start` to the end of its line. */
function readInline(
  source: string,
  start: number,
  kind: MarkdownLine['kind'],
): { end: number; tokens: Token[] } {
  const tokens: Token[] = [];
  const add = (text: string) => {
    const last = tokens.at(-1);
    if (last?.kind === 'text') last.text += text;
    else tokens.push({ kind: 'text', text });
  };
  const live = (what: string, at: number): never => {
    throw new Error(`Live ${what} in content[]: …${source.slice(Math.max(0, at - 20), at + 40)}…`);
  };

  let at = start;
  while (at < source.length && source[at] !== '\n') {
    const rest = source.slice(at, at + 2_000);
    const next = source[at + 1] ?? '';
    switch (source[at]) {
      case '\\':
        if (next === '\n') {
          if (kind === 'heading') live('heading that ends early', at);
          add('\n');
          at += 2;
          if (kind === 'quote') at += 2;
          while (source[at] === ' ' || source[at] === '\t') at += 1;
          if (BLOCK_START.test(source.slice(at, at + 200).split('\n', 1)[0] ?? '')) {
            live('block marker', at);
          }
        } else if (ASCII_PUNCTUATION.test(next)) {
          add(next);
          at += 2;
        } else {
          add('\\');
          at += 1;
        }
        break;
      case '`': {
        const fence = /^`+/.exec(rest)?.[0] ?? '';
        const span = new RegExp(`^${fence}([^]*?[^\`])${fence}(?!\`)`).exec(source.slice(at));
        if (!span) return live('backtick', at);
        const inner = (span[1] ?? '').replaceAll('\n', ' ');
        const isPadded = /^ .* $/.test(inner) && inner.trim() !== '';
        tokens.push({ kind: 'code', text: isPadded ? inner.slice(1, -1) : inner });
        at += span[0].length;
        break;
      }
      case '*': {
        const strong = /^\*\*([\w ()-]+:?)\*\*/.exec(rest);
        if (!strong) return live('emphasis', at);
        tokens.push({ kind: 'strong', text: strong[1] ?? '' });
        at += strong[0].length;
        break;
      }
      case '[': {
        const link = /^\[(?:[^\\\]]|\\.)*\]\(<((?:[^\\<>\n]|\\.)*)>\)/.exec(source.slice(at));
        if (!link) return live('bracket', at);
        tokens.push({ kind: 'link', text: (link[1] ?? '').replace(/\\([!-/:-@[-`{-~])/g, '$1') });
        at += link[0].length;
        break;
      }
      case '&': {
        const reference = /^&#(\d{1,7});/.exec(rest);
        if (reference) {
          add(String.fromCodePoint(Number(reference[1])));
          at += reference[0].length;
        } else if (/^&(?:#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/i.test(rest)) {
          live('entity', at);
        } else {
          add('&');
          at += 1;
        }
        break;
      }
      case '|':
        tokens.push({ kind: 'bar', text: '|' });
        at += 1;
        break;
      case '<':
        if (/^<(?:[a-z/!?]|[^\s<>@]*@[^\s<>]*>)/i.test(rest)) live('HTML', at);
        add('<');
        at += 1;
        break;
      case '_':
        // Two code units each way, since a letter outside the basic plane takes two.
        if (!/[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(source.slice(Math.max(0, at - 2), at + 3))) {
          live('underscore', at);
        }
        add('_');
        at += 1;
        break;
      case ']':
      case '~':
        live('bracket or tilde', at);
        break;
      case ' ':
      case '\t':
        // A paragraph and a heading both lose the spaces at the end of a line.
        if (!/^[ \t]+(?:\n|$)/.test(rest)) add(source[at] ?? '');
        at += 1;
        break;
      default:
        add(source[at] ?? '');
        at += 1;
    }
  }
  return { end: at + 1, tokens };
}

/** Splits a line into the text that leads it and its labeled fields. */
function toLine(kind: MarkdownLine['kind'], tokens: readonly Token[]): MarkdownLine {
  const cells: Token[][] = [[]];
  for (const token of tokens) {
    if (token.kind === 'bar') cells.push([]);
    else cells.at(-1)?.push(token);
  }
  const line: MarkdownLine = {
    kind,
    text: '',
    fields: {},
    codes: tokens.filter((token) => token.kind === 'code').map(({ text }) => text),
  };
  cells.forEach((cell, index) => {
    const [first, ...rest] = cell[0]?.text === ' ' && index > 0 ? cell.slice(1) : cell;
    const isField = first?.kind === 'strong' && first.text.endsWith(':');
    const isLast = index === cells.length - 1;
    // One space on each side of a value separates it from its label and the next bar. Any other is a reference, and part of the value.
    const read = (parts: readonly Token[]) => {
      const text = parts.map((part) => part.text).join('');
      return isLast ? text : text.slice(0, -1);
    };
    if (isField) line.fields[first.text.slice(0, -1)] = read(rest).slice(1);
    else if (index === 0) line.text = read(cell);
    else throw new Error(`A bar in content[] is not followed by a label: ${read(cell)}`);
  });
  return line;
}

/** Reads Markdown the way a CommonMark parser would, for the constructs the tools render. */
export function readMarkdown(source: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let at = 0;
  while (at < source.length) {
    if (source[at] === '\n') {
      at += 1;
      continue;
    }
    const rest = source.slice(at);
    const fence = /^(`{3,})[a-z]*\n/.exec(rest);
    if (fence) {
      const body = rest.slice(fence[0].length);
      const close = new RegExp(`(?:^|\\n)${fence[1]}\`*(?:\\n|$)`).exec(body);
      if (!close) throw new Error('A fenced block in content[] is not closed.');
      lines.push({ kind: 'fence', text: body.slice(0, close.index), fields: {}, codes: [] });
      at += fence[0].length + close.index + close[0].length;
      continue;
    }
    const [marker = '', heading, item, quote] = LINE_MARKER.exec(rest) ?? [];
    const kind = heading ? 'heading' : item ? 'item' : quote ? 'quote' : 'text';
    if (kind === 'text' && BLOCK_START.test(rest.split('\n', 1)[0] ?? '')) {
      throw new Error(`Live block marker in content[]: ${rest.slice(0, 40)}`);
    }
    const { end, tokens } = readInline(source, at + marker.length, kind);
    lines.push(toLine(kind, tokens));
    at = end;
  }
  return lines;
}

/** One row of a list: a heading or a list item, with the lines under it. */
export interface ShownRow {
  fields: ShownFields;
  /** Lines under the heading that hold no fields. */
  prose: string[];
  /** The heading's text, or an item's text before its first field. */
  title: string;
}

/** A list tool's `content[]`. A part that is not shown is absent. */
export interface ListContent {
  filters?: string[];
  nextCursor?: string;
  notice?: string;
  /** Fields of the line it opens with. */
  opening: ShownFields;
  rows: ShownRow[];
  sortedBy?: string;
  total?: number;
}

const NEXT_PAGE = 'Next page: same arguments, with cursor ';

/** Reads the `content[]` of a list tool. The enrichment is its last block. */
export function readList([result = '', trailer = '']: readonly string[]): ListContent {
  const [opening, ...lines] = readMarkdown(result);
  if (opening?.kind !== 'text') throw new Error('content[] does not open with its own fields.');
  const content: ListContent = { opening: opening.fields, rows: [] };

  for (const { codes, fields, kind, text } of lines) {
    if (kind === 'heading' || kind === 'item') {
      content.rows.push({ title: text, fields, prose: [] });
      continue;
    }
    const [cursor] = codes;
    if (cursor !== undefined && text === NEXT_PAGE + cursor) {
      content.nextCursor = cursor;
      continue;
    }
    const row = content.rows.at(-1);
    if (!row) throw new Error(`A line in content[] belongs to no row: ${text}`);
    if (text !== '') row.prose.push(text);
    Object.assign(row.fields, fields);
  }

  for (const { codes, fields, text } of readMarkdown(trailer)) {
    const total = /^(\d+) total$/.exec(text)?.[1];
    if (total !== undefined) content.total = Number(total);
    if ('Sorted by' in fields) content.sortedBy = fields['Sorted by'];
    if ('Filters' in fields) content.filters = fields.Filters === 'none' ? [] : codes;
  }
  // A notice is Markdown in structuredContent too, so it is compared as it was written.
  const quoted = trailer.match(/^> .*$/gm);
  if (quoted) content.notice = quoted.map((line) => line.slice(2)).join('\n');
  return content;
}

/** Runs a list call that must succeed, and checks that both surfaces agree on everything but the rows, whose labels each tool's own test knows. */
export async function callList<Tool extends AnyToolDefinition>(
  tool: Tool,
  args: Arguments = {},
  options: { signal?: AbortSignal } = {},
): Promise<{ content: ListContent; data: Data<Tool> }> {
  const { blocks, data } = await callTool(tool, args, options);
  const content = readList(blocks);
  const { appliedFilters, appliedSort, next_cursor, notice, totalCount } = data as Record<
    string,
    unknown
  >;
  expect({
    filters: content.filters,
    nextCursor: content.nextCursor,
    notice: content.notice,
    sortedBy: content.sortedBy,
    total: content.total,
  }).toEqual({
    filters: appliedFilters,
    nextCursor: next_cursor,
    notice,
    sortedBy: appliedSort,
    total: totalCount,
  });
  return { content, data };
}

/**
 * The fields `content[]` must show for a row: every one the row has, and no other.
 *
 * @param labels - The label of each output field. A field without one fails the test.
 */
export function shownAs(row: object, labels: Readonly<Record<string, string>>): ShownFields {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      const label = labels[key];
      if (label === undefined) throw new Error(`No label is given for the output field ${key}.`);
      // The Hub may have cut the list that this counts, so the text gives it as the least there are.
      const isLeast = key.endsWith('_count') && key.replace(/_count$/, '_may_be_cut') in row;
      if (!Array.isArray(value)) {
        if (key.endsWith('_bytes')) return [label, `${value} bytes`];
        return [label, isLeast ? `at least ${value}` : String(value)];
      }
      const none = key === 'licenses' ? 'not declared' : 'none';
      return [label, value.length > 0 ? value.join(', ') : none];
    }),
  );
}
