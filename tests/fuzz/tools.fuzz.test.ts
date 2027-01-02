/**
 * @fileoverview Property tests of all ten tools: whatever a caller sends, whatever a repository's author wrote, and however the Hub fails, a call ends in a result both surfaces agree on or in an error the tool declares. Every seed is fixed, so a failure repeats.
 * @module tests/fuzz/tools.fuzz.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { ADVERSARIAL_STRINGS, fuzzTool } from '@cyanheads/mcp-ts-core/testing/fuzz';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core/tools';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRepo } from '@/mcp-server/tools/definitions/get-repo.tool.js';
import { listFiles } from '@/mcp-server/tools/definitions/list-files.tool.js';
import { listRefs } from '@/mcp-server/tools/definitions/list-refs.tool.js';
import { lookupVocabulary } from '@/mcp-server/tools/definitions/lookup-vocabulary.tool.js';
import { readCard } from '@/mcp-server/tools/definitions/read-card.tool.js';
import { readFile } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { readRows } from '@/mcp-server/tools/definitions/read-rows.tool.js';
import { searchDatasets } from '@/mcp-server/tools/definitions/search-datasets.tool.js';
import { searchModels } from '@/mcp-server/tools/definitions/search-models.tool.js';
import { searchSpaces } from '@/mcp-server/tools/definitions/search-spaces.tool.js';
import { disposeHubService, initHubService } from '@/services/huggingface-hub/hub-service.js';
import {
  EXAMPLE_CALLS,
  RECORD_CALLS,
  type ToolName,
} from '../fixtures/huggingface-hub/example-calls.js';
import { answerFor, requests } from '../helpers/stand-in-hub.js';
import { advertisedInput, callTool, readMarkdown } from '../helpers/tool-harness.js';

const TOOLS: Record<ToolName, AnyToolDefinition> = {
  hfhub_search_models: searchModels,
  hfhub_search_datasets: searchDatasets,
  hfhub_search_spaces: searchSpaces,
  hfhub_get_repo: getRepo,
  hfhub_read_card: readCard,
  hfhub_read_file: readFile,
  hfhub_read_rows: readRows,
  hfhub_list_files: listFiles,
  hfhub_list_refs: listRefs,
  hfhub_lookup_vocabulary: lookupVocabulary,
};
const EACH_TOOL = Object.entries(TOOLS) as [ToolName, AnyToolDefinition][];

const SEED = 20_261_222;

/** Starts over with empty caches and a full quota, which a few hundred calls would spend. */
function resetService() {
  disposeHubService();
  initHubService({ mcpServerVersion: '0.0.0-test' } as AppConfig);
  requests.length = 0;
}
beforeEach(resetService);

afterEach(() => {
  disposeHubService();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Runs a property from a fixed seed, each run on a service of its own. */
const check = <T>(arbitrary: fc.Arbitrary<T>, numRuns: number, test: (value: T) => Promise<void>) =>
  fc.assert(
    fc.property(arbitrary, async (value) => {
      resetService();
      await test(value);
    }),
    { seed: SEED, numRuns },
  );

/** Pieces that mean something in a path, a URL, a git ref, or Markdown. */
const PIECES = [
  ...['/', '//', '.', '..', '%2e%2e', '%2F', '\\', '?', '#', '@{', ':', '~', '.lock', '.git'],
  ...['datasets/', 'https://huggingface.co/', 'https://hf.co/', 'https://example.com/', 'hf://'],
  ...['main', 'README.md', 'a', 'b/c', '1. ', '- ', '> ', '# ', '---', '===', '**x:** ', '| '],
  ...['`', '```', '*', '_', '~~', '[', '](', ')', '![', '<b>', '<!--', '&amp;', '&#35;', '"'],
  ...[' ', '\t', '\n', '\r\n', '\u00a0', '\u2028', '\u202e', '\u0000', '\ud800', 'é', '😀'],
] as const;

const hostileText = fc
  .array(fc.oneof(fc.constantFrom(...PIECES), fc.string({ maxLength: 3 })), {
    maxLength: 8,
  })
  .map((pieces) => pieces.join(''));

/** What a client could put in one argument. */
const anyArgument = fc.oneof(
  { weight: 6, arbitrary: hostileText },
  { weight: 2, arbitrary: fc.constantFrom(...ADVERSARIAL_STRINGS) },
  { weight: 1, arbitrary: fc.integer() },
  { weight: 1, arbitrary: fc.boolean() },
  { weight: 1, arbitrary: fc.array(hostileText, { maxLength: 3 }) },
  { weight: 1, arbitrary: fc.constantFrom(null, {}, '[]', '["a"]', 0.5, '7', 'true') },
);

/** Arguments of a tool: most as in its example call or absent, the others anything. */
function argumentsOf(name: ToolName): fc.Arbitrary<Record<string, unknown>> {
  const example: Readonly<Record<string, unknown>> = EXAMPLE_CALLS[name];
  const inputs = Object.keys(advertisedInput(TOOLS[name]).properties);
  return fc.record(
    Object.fromEntries(
      inputs.map((input) => [
        input,
        fc.oneof(
          // About two arguments of a call are odd, however many the tool takes.
          { weight: inputs.length, arbitrary: fc.constant(example[input]) },
          { weight: 2, arbitrary: anyArgument },
        ),
      ]),
    ),
  );
}

type Outcome = Awaited<ReturnType<typeof runToolContract>>;

const run = (tool: AnyToolDefinition, args: Readonly<Record<string, unknown>>): Promise<Outcome> =>
  runToolContract(tool, args as never);

const textOf = ({ content }: Outcome): string[] =>
  content.map((block) => (block.type === 'text' ? block.text : ''));

/** The error of a failed call, checked against what every failure must be. Undefined for a result. */
function failureOf(tool: AnyToolDefinition, outcome: Outcome) {
  if (!outcome.isError) return;
  const { error } = outcome.structuredContent as {
    error: {
      code: number;
      data?: { reason?: string; recovery?: { hint: string }; retryable?: boolean };
      message: string;
    };
  };
  expect(error.code, error.message).not.toBe(JsonRpcErrorCode.InternalError);
  const { reason, recovery } = error.data ?? {};
  // The framework refuses arguments outside the schema with a reason of its own.
  if (reason !== undefined && error.code !== JsonRpcErrorCode.InvalidParams) {
    const declared = tool.errors?.find((entry) => entry.reason === reason);
    expect({ code: error.code, recovery: recovery?.hint }).toEqual({
      code: declared?.code,
      recovery: declared?.recovery,
    });
  }
  return error;
}

/** All text in a value, wherever it is nested. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(stringsIn) : [];
}

/**
 * Checks that `content[]` is inert Markdown that reads back every text of `structuredContent`. A code span shows a line break as a space, which is Markdown's own rule.
 */
function expectSameText(outcome: Outcome) {
  const { notice, ...data } = outcome.structuredContent as Record<string, unknown>;
  const blocks = textOf(outcome);
  const lines = blocks.flatMap((block) => readMarkdown(block));
  const shown = lines.flatMap((line) => [line.text, ...Object.values(line.fields)]);
  const codes = lines.flatMap((line) => line.codes);
  for (const text of stringsIn(data)) {
    const inCode = text.replaceAll('\n', ' ');
    if (
      !shown.some((part) => part.includes(text)) &&
      !codes.some((part) => part.includes(inCode))
    ) {
      expect.fail(`content[] does not show ${JSON.stringify(text)}:\n${blocks.join('\n')}`);
    }
  }
  if (notice !== undefined) expect(blocks.at(-1)).toContain(`> ${notice}`);
}

describe.each(EACH_TOOL)('%s', (name, tool) => {
  it('survives generated and adversarial inputs', async () => {
    for (const seed of [SEED, SEED + 1, SEED + 2]) {
      resetService();
      const report = await fuzzTool(tool, { numRuns: 20, numAdversarial: 10, seed });
      expect(report.crashes).toEqual([]);
      expect(report.leaks).toEqual([]);
      expect(report.prototypePollution).toBe(false);
    }
  });

  it('ends any call in a result or a declared error, and asks the Hub only for what it answers', async () => {
    let results = 0;
    await check(argumentsOf(name), 150, async (args) => {
      const outcome = await run(tool, args);
      if (failureOf(tool, outcome)) for (const block of textOf(outcome)) readMarkdown(block);
      else {
        results += 1;
        expectSameText(outcome);
      }
      for (const { url } of requests) expect(answerFor(new URL(url)), url).toBeDefined();
    });
    // Were every call refused, the property would hold and prove nothing.
    expect(results).toBeGreaterThan(5);
  });
});

/** Any version of a recorded answer: other text and numbers, and fields left out or null, but for those that name a row. */
function variantsOf(value: unknown): fc.Arbitrary<unknown> {
  if (typeof value === 'string') {
    const isId = /^[\w.-]+\/[\w.-]+$/.test(value);
    const [, prefix = ''] = /^([a-z_]+:)/.exec(value) ?? [];
    return fc.oneof(
      fc.constant(value),
      // Markdown cannot tell a carriage return from a line feed, and an ID, which can be a heading, is one line.
      hostileText.map(
        (text) => prefix + text.replaceAll('\r', '').replaceAll('\n', isId ? '' : '\n'),
      ),
    );
  }
  if (typeof value === 'number') {
    return fc.oneof(fc.constant(value), fc.constantFrom(0, 0.5, Number.MAX_SAFE_INTEGER));
  }
  if (Array.isArray(value)) {
    return fc.tuple(...value.slice(0, 3).map(variantsOf));
  }
  if (typeof value !== 'object' || value === null) return fc.constant(value);
  // A record of counts has entries where others have fields, and `license` is the tag list the example call asks for.
  const isCounts = Object.values(value).every((field) => typeof field === 'number');
  const KEPT = [
    ...['id', 'label', 'level', 'name', 'path', 'ref', 'size', 'targetCommit', 'type'],
    ...['filesWithIssues', 'license', 'scansDone'],
    ...[
      'config',
      'configs',
      'dataset',
      'dataset_info',
      'failed',
      'feature_idx',
      'features',
      'num_rows',
      'num_rows_total',
      'partial',
    ],
    ...['pending', 'row', 'row_idx', 'rows', 'split', 'splits', 'truncated_cells'],
  ];
  return fc.record(
    Object.fromEntries(
      Object.entries(value).map(([key, field]) => [
        key,
        isCounts || KEPT.includes(key)
          ? variantsOf(field)
          : fc.oneof(
              { weight: 6, arbitrary: variantsOf(field) },
              { weight: 1, arbitrary: fc.constantFrom(null, undefined) },
            ),
      ]),
    ),
  );
}

/** Puts `answer` in place of the stand-in for the requests it does not return undefined for. */
function overrideHub(answer: (url: URL) => Response | undefined) {
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const url = new URL(new Request(...args).url);
    const response = answer(url) ?? answerFor(url);
    if (!response) throw new TypeError(`No answer for ${url.href}`);
    return response;
  });
}

const file = (body: ConstructorParameters<typeof Response>[0]) =>
  new Response(body, { headers: { 'x-repo-commit': 'c'.repeat(40) } });

describe('what repository authors write', () => {
  const HUB = 'https://huggingface.co/api';
  it.each<[ToolName, string]>([
    ['hfhub_search_models', `${HUB}/models`],
    ['hfhub_search_datasets', `${HUB}/datasets`],
    ['hfhub_search_spaces', `${HUB}/spaces`],
    ['hfhub_get_repo', `${HUB}/models/a/b`],
    ['hfhub_get_repo', `${HUB}/datasets/a/b`],
    ['hfhub_get_repo', `${HUB}/spaces/a/b`],
    ['hfhub_get_repo', `${HUB}/models/a/b/scan`],
    ['hfhub_get_repo', `${HUB}/models/a/b?expand[]=evalResults`],
    ['hfhub_get_repo', `${HUB}/datasets/a/b/leaderboard`],
    ['hfhub_list_files', `${HUB}/models/a/b/tree/main`],
    ['hfhub_list_refs', `${HUB}/models/a/b/refs`],
    ['hfhub_lookup_vocabulary', `${HUB}/datasets-tags-by-type`],
  ])('reads the same on both surfaces of %s, for answers like %s', async (name, address) => {
    const { pathname } = new URL(address);
    const recorded: unknown = await answerFor(new URL(address))?.json();
    const [, repoType = ''] = /\/api\/(model|dataset|space)s\//.exec(pathname) ?? [];
    const args = { ...EXAMPLE_CALLS[name], ...(repoType && { repo_type: repoType }) };
    const ofThisKind = new RegExp(
      `^${pathname.replace('/a/b', '/example-org/example-model')}(?:/unet)?$`,
    );
    await check(variantsOf(recorded), 60, async (body) => {
      overrideHub(({ pathname: asked }) =>
        ofThisKind.test(asked) ? Response.json(body) : undefined,
      );
      const outcome = await run(TOOLS[name], args);
      expect(failureOf(TOOLS[name], outcome)).toBeUndefined();
      expectSameText(outcome);
    });
  });

  it.each([
    ['dataset', 'https://datasets-server.huggingface.co/size', 'dataset_structure'],
    ['dataset', 'https://datasets-server.huggingface.co/info?config=cola', 'config_details'],
    ['space', `${HUB}/spaces/hardware`, 'hardware_details'],
  ] as const)(
    'reads the same on both surfaces of a %s record, for answers like %s',
    async (type, address, field) => {
      const { host, pathname } = new URL(address);
      const recorded: unknown = await answerFor(new URL(address))?.json();
      let given = 0;
      await check(variantsOf(recorded), 100, async (body) => {
        overrideHub((asked) =>
          asked.host === host && asked.pathname === pathname ? Response.json(body) : undefined,
        );
        const outcome = await run(getRepo, RECORD_CALLS[type]);
        expect(failureOf(getRepo, outcome)).toBeUndefined();
        expectSameText(outcome);
        if (field in (outcome.structuredContent as object)) given += 1;
      });
      // Were every answer unreadable, the property would hold and prove nothing.
      expect(given).toBeGreaterThan(5);
    },
  );

  const documentText = fc.array(hostileText, { maxLength: 12 }).map((lines) => lines.join('\n'));

  it('reads the same on both surfaces of hfhub_read_card, for any README', async () => {
    await check(documentText, 150, async (text) => {
      overrideHub(() => file(text));
      const { sections: _, ...args } = EXAMPLE_CALLS.hfhub_read_card;
      const outcome = await run(readCard, args);
      const failure = failureOf(readCard, outcome);
      if (text.includes('\u0000')) expect(failure?.data?.reason).toBe('not_text');
      else {
        expect(failure).toBeUndefined();
        expectSameText(outcome);
      }
    });
  });

  it('comes back whole from the parts of hfhub_read_file, for any text and any part size', async () => {
    const cases = fc.tuple(documentText, fc.integer({ min: 1, max: 40 }));
    await check(cases, 80, async ([written, maxChars]) => {
      const text = written.replaceAll('\u0000', '').toWellFormed();
      overrideHub(() => file(text));
      const parts: string[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const part: { data: { next_offset?: number | undefined; text: string } } = await callTool(
          readFile,
          { ...EXAMPLE_CALLS.hfhub_read_file, offset, max_chars: maxChars },
        );
        parts.push(part.data.text);
        offset = part.data.next_offset;
      }
      expect(parts.join('')).toBe(text.replace(/\r\n?/g, '\n'));
    });
  });

  it('reads the same on both surfaces of hfhub_read_rows, for hostile cell text and nested values', async () => {
    const cellCase = fc.record({
      colName: hostileText.map((text) => text || 'col'),
      textCell: documentText,
      nestedText: hostileText,
      maxCellChars: fc.integer({ min: 1, max: 200 }),
    });
    await check(cellCase, 80, async ({ colName, maxCellChars, nestedText, textCell }) => {
      overrideHub((asked) =>
        asked.host === 'datasets-server.huggingface.co' && asked.pathname === '/rows'
          ? Response.json({
              features: [
                { feature_idx: 0, name: colName, type: { dtype: 'string', _type: 'Value' } },
                {
                  feature_idx: 1,
                  name: 'meta',
                  type: { note: { dtype: 'string', _type: 'Value' } },
                },
              ],
              rows: [
                {
                  row_idx: 0,
                  row: { [colName]: textCell, meta: { note: nestedText, items: [nestedText] } },
                  truncated_cells: [],
                },
              ],
              num_rows_total: 1,
              num_rows_per_page: 100,
              partial: false,
            })
          : undefined,
      );
      const outcome = await run(readRows, {
        ...EXAMPLE_CALLS.hfhub_read_rows,
        max_cell_chars: maxCellChars,
      });
      expect(failureOf(readRows, outcome)).toBeUndefined();
      const { rows } = outcome.structuredContent as { rows: { row: Record<string, unknown> }[] };
      for (const text of stringsIn(rows[0]?.row)) expect(text).not.toContain('\r');
      expectSameText(outcome);
    });
  });

  it('is text or refused as not_text by hfhub_read_file, for any bytes', async () => {
    await check(fc.uint8Array({ maxLength: 12 }), 200, async (bytes) => {
      overrideHub(() => file(bytes));
      const outcome = await run(readFile, {
        ...EXAMPLE_CALLS.hfhub_read_file,
        max_chars: 100,
      });
      const failure = failureOf(readFile, outcome);
      if (failure) expect(failure.data?.reason).toBe('not_text');
      else {
        const { text } = outcome.structuredContent as { text: string };
        const decoded = Buffer.from(bytes).toString().replace(/\r\n?/g, '\n');
        expect(text).toBe(decoded);
        expect(text).not.toContain('\ufffd');
        expectSameText(outcome);
      }
    });
  });
});

describe('answers in a form the Hub does not use', () => {
  it.each(EACH_TOOL)(
    'fail %s without a retry, or are read as far as they fit',
    async (name, tool) => {
      await check(fc.jsonValue({ maxDepth: 3 }), 60, async (body) => {
        const asked: string[] = [];
        overrideHub(({ href }) => {
          asked.push(href);
          return Response.json(body, { headers: { 'x-repo-commit': 'c'.repeat(40) } });
        });
        const outcome = await run(tool, EXAMPLE_CALLS[name]);
        const failure = failureOf(tool, outcome);
        if (failure && failure.data?.reason === undefined) {
          expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
          expect(failure.data?.retryable).toBe(false);
        }
        // A call can read several addresses, but asks for none of them twice.
        expect(asked).toEqual([...new Set(asked)]);
      });
    },
  );
});

describe('failures of the Hub', () => {
  const MARK = 'text-the-hub-wrote';
  const STATUSES = [400, 401, 403, 404, 408, 409, 410, 422, 429, 451, 500, 501, 502, 503, 504];

  it.each(EACH_TOOL)('are told by %s in its own words, for every status', async (name, tool) => {
    vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z') });
    for (const status of STATUSES) {
      resetService();
      overrideHub(
        () =>
          new Response(MARK, {
            status,
            headers: { 'x-error-message': MARK, 'x-request-id': MARK, 'retry-after': '60' },
          }),
      );
      const pending = run(tool, EXAMPLE_CALLS[name]);
      await vi.advanceTimersByTimeAsync(30_000);
      const outcome = await pending;
      expect(outcome.isError, `HTTP ${status}`).toBe(true);
      expect(JSON.stringify(outcome), `HTTP ${status}`).not.toContain(MARK);
      // Only a 400 blames this server: it built a request the Hub does not take.
      if (status !== 400) failureOf(tool, outcome);
    }
  });
});
