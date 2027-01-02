/**
 * @fileoverview Tests for hfhub_read_rows, run from arguments to both result surfaces against a scripted Hub and dataset viewer.
 * @module tests/tools/read-rows.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { causeOf } from '@/mcp-server/tools/dataset-structure.js';
import viewer from '../fixtures/huggingface-hub/dataset-viewer.json' with { type: 'json' };
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import {
  type Answer,
  advertisedInput,
  callTool,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  movedTo,
  never,
  quotaSpent,
  readMarkdown,
  useHub,
} from '../helpers/tool-harness.js';

const hub = useHub();
const { readRows } = await hub.load(
  () => import('@/mcp-server/tools/definitions/read-rows.tool.js'),
);
const { readRows: strictReadRows } = await hub.load(
  () => import('@/mcp-server/tools/definitions/read-rows.tool.js'),
  { clampLimits: false },
);

const REPO = 'example-org/example-dataset';
const RECORD_PATH = `/api/datasets/${REPO}`;
const VIEWER = 'https://datasets-server.huggingface.co';
const SIZE = `${VIEWER}/size`;
const ROWS = `${VIEWER}/rows`;
const SEARCH = `${VIEWER}/search`;
const FILTER = `${VIEWER}/filter`;
const COMMIT = '740312add88f781978c0658806c59bc2815b9866';
const OPEN = { id: REPO, gated: false, sha: COMMIT, tags: ['license:mit'] };

interface Recorded {
  body: object;
  headers: Record<string, string>;
  status: number;
}
const recorded =
  ({ body, headers, status }: Recorded): Answer =>
  () =>
    Response.json(body, { headers, status });

const hubError = (name: keyof typeof errors): Response =>
  new Response(errors[name].body, {
    status: errors[name].status,
    headers: errors[name].headers as Record<string, string>,
  });

const sizeOf = (
  configs: Record<string, readonly string[]>,
  { failed = [], pending = [] }: { failed?: string[]; pending?: string[] } = {},
) => {
  const entries = Object.entries(configs);
  return {
    size: {
      dataset: { num_rows: entries.length * 10, estimated_num_rows: null },
      configs: entries.map(([config]) => ({
        config,
        num_rows: 10,
        num_columns: 2,
        estimated_num_rows: null,
      })),
      splits: entries.flatMap(([config, splits]) =>
        splits.map((split) => ({ config, split, num_rows: 10, estimated_num_rows: null })),
      ),
    },
    partial: false,
    failed: failed.map((config) => ({ config, split: null })),
    pending: pending.map((config) => ({ config, split: null })),
  };
};

const RECOVERY = {
  invalid_repo_id: 'Pass repo_id as namespace/name, exactly as hfhub_search_datasets returns it.',
  conflicting_filters:
    'Pass either query for full-text search or where for a column condition, not both, then call hfhub_read_rows again.',
  repo_not_found:
    'Check the spelling, or find the dataset with hfhub_search_datasets. Private repositories are never returned.',
  repo_disabled:
    'Hugging Face has disabled this dataset. Choose another with hfhub_search_datasets.',
  repo_gated:
    "This server cannot read rows of a gated dataset; a person with approval can inspect it on the dataset's huggingface.co page. hfhub_get_repo, hfhub_read_card, and hfhub_list_files still work.",
  config_required:
    'Pass one of the listed configuration names as config, exact including case, or call hfhub_get_repo with dataset_structure set to true to inspect all configurations.',
  split_required:
    'Pass one of the listed split names as split, exact including case, or call hfhub_get_repo with config set to inspect its splits.',
  config_or_split_not_found:
    'Pass an exact config and split name (including case) from the error message or from hfhub_get_repo with dataset_structure set to true.',
  unknown_column:
    'Pass exact column names (including case) from the listed columns, or omit columns to return all columns.',
  invalid_where:
    'Check the where syntax (for example, "category"=\'closed_qa\' or "label"=1) and verify exact column names and types with hfhub_get_repo using config.',
  viewer_index_loading:
    'Wait a moment and retry the search or filter, or call hfhub_read_rows without query or where to browse rows immediately.',
  viewer_unavailable:
    'Use hfhub_get_repo and hfhub_list_files to inspect the dataset files directly, or retry hfhub_read_rows later if the viewer is still processing it.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_read_rows again with the same arguments.',
} as const;
type Reason = keyof typeof RECOVERY;

const CODES: Record<Reason, JsonRpcErrorCode> = {
  invalid_repo_id: JsonRpcErrorCode.ValidationError,
  conflicting_filters: JsonRpcErrorCode.ValidationError,
  repo_not_found: JsonRpcErrorCode.NotFound,
  repo_disabled: JsonRpcErrorCode.Forbidden,
  repo_gated: JsonRpcErrorCode.Forbidden,
  config_required: JsonRpcErrorCode.ValidationError,
  split_required: JsonRpcErrorCode.ValidationError,
  config_or_split_not_found: JsonRpcErrorCode.NotFound,
  unknown_column: JsonRpcErrorCode.ValidationError,
  invalid_where: JsonRpcErrorCode.ValidationError,
  viewer_index_loading: JsonRpcErrorCode.ServiceUnavailable,
  viewer_unavailable: JsonRpcErrorCode.ServiceUnavailable,
  rate_limited: JsonRpcErrorCode.RateLimited,
};

const refused = (reason: Reason) => ({
  code: CODES[reason],
  reason,
  recovery: RECOVERY[reason],
});

/** Runs `hfhub_read_rows` and checks that `content[]` parses as inert Markdown and carries the notice. */
async function read(args: Record<string, unknown>, toolDef = readRows) {
  const { blocks, data } = await callTool(toolDef, { repo_id: REPO, ...args });
  const lines = blocks.flatMap(readMarkdown);
  if (data.notice !== undefined) expect(blocks.at(-1)).toContain(`> ${data.notice}`);
  return { blocks, data, lines };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('definition', () => {
  it('has the expected name, title, hints, and declared errors', () => {
    expect(readRows).toMatchObject({
      name: 'hfhub_read_rows',
      title: 'Read dataset rows',
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
    expect(
      readRows.errors?.map(({ code, reason, recovery }) => ({ code, reason, recovery })),
    ).toEqual(
      expect.arrayContaining((Object.keys(RECOVERY) as Reason[]).map((reason) => refused(reason))),
    );
    expect(readRows.errors).toHaveLength(Object.keys(RECOVERY).length);
  });

  it('advertises no maximum in default mode and maximum 100 on limit in strict mode', () => {
    const defaultSchema = advertisedInput(readRows);
    expect(defaultSchema.required).toEqual(['repo_id']);
    for (const prop of Object.values(defaultSchema.properties)) {
      expect(prop).not.toHaveProperty('maximum');
    }
    expect(defaultSchema.properties.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      default: 5,
    });
    expect(defaultSchema.properties.offset).toMatchObject({
      type: 'integer',
      minimum: 0,
      default: 0,
    });
    expect(defaultSchema.properties.max_cell_chars).toMatchObject({
      type: 'integer',
      minimum: 1,
      default: 2_000,
    });

    const strictSchema = advertisedInput(strictReadRows);
    expect(strictSchema.properties.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 100,
      default: 5,
    });
    expect(strictSchema.properties.max_cell_chars).not.toHaveProperty('maximum');
  });
});

describe('validation and Hub resolution', () => {
  it.each([
    ['a model prefix', { repo_id: 'models/gpt2' }],
    ['a Space URL', { repo_id: 'https://huggingface.co/spaces/a/b' }],
    ['another host', { repo_id: 'https://example.com/datasets/a/b' }],
    ['trailing path', { repo_id: 'https://huggingface.co/datasets/a/b/tree/main' }],
  ])('fails locally as invalid_repo_id for %s with 0 requests', async (_case, args) => {
    expectFailure(await failTool(readRows, args), refused('invalid_repo_id'));
    expect(hub.requests()).toEqual([]);
  });

  it('fails locally as conflicting_filters when both query and where are set', async () => {
    expectFailure(
      await failTool(readRows, {
        repo_id: REPO,
        config: 'main',
        split: 'test',
        query: 'ducks',
        where: '"category"=\'closed_qa\'',
      }),
      refused('conflicting_filters'),
    );
    expect(hub.requests()).toEqual([]);
  });

  it('short-circuits gated datasets as repo_gated with 1 Hub request and 0 viewer calls', async () => {
    hub.answer(RECORD_PATH, json({ ...OPEN, gated: 'auto' }));
    expectFailure(
      await failTool(readRows, { repo_id: REPO, config: 'default', split: 'train' }),
      refused('repo_gated'),
    );
    expect(hub.requests().map(({ host, pathname }) => host + pathname)).toEqual([
      `huggingface.co${RECORD_PATH}`,
    ]);
  });

  it('propagates repo_not_found and repo_disabled from Hub', async () => {
    hub.answer(RECORD_PATH, hubError('repoNotFound'));
    expectFailure(await failTool(readRows, { repo_id: REPO }), refused('repo_not_found'));

    hub.answer(
      RECORD_PATH,
      new Response('', {
        status: 403,
        headers: { 'x-error-message': 'Access to this resource is disabled.' },
      }),
    );
    expectFailure(await failTool(readRows, { repo_id: REPO }), refused('repo_disabled'));
  });

  it('resolves a former repo_id via getRepo and sends the current ID to the viewer', async () => {
    hub.answer('/api/datasets/squad', movedTo('/api/datasets/rajpurkar/squad'));
    hub.answer('/api/datasets/rajpurkar/squad', json({ ...OPEN, id: 'rajpurkar/squad' }));
    hub.answer(ROWS, recorded(viewer.rows));

    const { data, blocks } = await read({
      repo_id: 'squad',
      config: 'plain_text',
      split: 'train',
      limit: 2,
    });
    expect(data).toMatchObject({
      repo_id: 'rajpurkar/squad',
      requested_id: 'squad',
      config: 'plain_text',
      split: 'train',
      total_count: 1_319,
      next_offset: 2,
      truncated: true,
    });
    expect(blocks[0]).toContain('**Requested as:** squad');
    const viewerReq = hub.requests().find(({ host }) => host === 'datasets-server.huggingface.co');
    expect(viewerReq?.searchParams.get('dataset')).toBe('rajpurkar/squad');
  });
});

describe('config, split, and request efficiency', () => {
  it('spends exactly 1 Hub + 1 Viewer request when config and split are provided, and 0 on cached re-projection', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, recorded(viewer.rows));

    const first = await read({
      config: 'main',
      split: 'test',
      columns: 'question',
      limit: 2,
      max_cell_chars: 20,
    });
    expect(first.data).toMatchObject({
      repo_id: REPO,
      config: 'main',
      split: 'test',
      columns: ['question'],
      offset: 0,
      total_count: 1_319,
      next_offset: 2,
      truncated: true,
    });
    expect(first.data.rows).toHaveLength(2);
    expect(Object.keys(first.data.rows[0]?.row ?? {})).toEqual(['question']);
    expect(first.data.rows[0]?.cut_cells).toEqual([
      { column: 'question', original_chars: viewer.rows.body.rows[0]?.row.question.length },
    ]);
    expect(first.data.notice).toContain('max_cell_chars (20)');
    expect(hub.requests().map(({ host, pathname }) => host + pathname)).toEqual([
      `huggingface.co${RECORD_PATH}`,
      'datasets-server.huggingface.co/rows',
    ]);

    // Repeat with different columns & larger max_cell_chars: 0 requests and full cached text intact!
    const second = await read({ config: 'main', split: 'test', limit: 2, max_cell_chars: 5_000 });
    expect(second.data.columns).toEqual(['question', 'answer']);
    expect(second.data.rows[0]?.row.question).toBe(viewer.rows.body.rows[0]?.row.question);
    expect(second.data.rows[0]).not.toHaveProperty('cut_cells');
    expect(hub.requests()).toHaveLength(2);
  });

  it('auto-selects lone config and lone split via cached /size', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({ default: ['test'] })));
    hub.answer(ROWS, recorded(viewer.rows));

    const { data } = await read({});
    expect(data).toMatchObject({ config: 'default', split: 'test' });
    expect(hub.requests().map(({ pathname }) => pathname)).toEqual([RECORD_PATH, '/size', '/rows']);
  });

  it('fails as config_required with bounded list on wide multi-config datasets (59 configs)', async () => {
    const wideConfigs = Object.fromEntries(
      Array.from({ length: 59 }, (_, i) => [`subject_${i}`, ['test']]),
    );
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf(wideConfigs)));

    const failure = await failTool(readRows, { repo_id: REPO });
    expectFailure(failure, refused('config_required'));
    expect(failure.message).toContain('subject_0');
    expect(failure.message).toContain('subject_24');
    expect(failure.message).not.toContain('subject_25');
    expect(failure.message).toContain('and 34 more (59 total)');
  });

  it('does not auto-select a single counted config when pending or failed configs exist', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({ only: ['train'] }, { pending: ['other'] })));

    const failure = await failTool(readRows, { repo_id: REPO });
    expectFailure(failure, refused('config_required'));
    expect(failure.message).toContain('1 pending');
  });

  it('fails as split_required when split is omitted on a multi-split configuration', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(SIZE, recorded(viewer.sizeOne));

    const failure = await failTool(readRows, { repo_id: REPO });
    expectFailure(failure, refused('split_required'));
    expect(failure.text).not.toContain('\\`');
    expect(failure.message).toContain('"train"');
    expect(failure.message).toContain('"validation"');
  });

  it('consults /size only after 404 ResponseNotFound when both config and split were provided', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, recorded(viewer.refused.unknownConfig));
    hub.answer(SIZE, recorded(viewer.size));

    const failure = await failTool(readRows, { repo_id: REPO, config: 'COLA', split: 'train' });
    expectFailure(failure, refused('config_or_split_not_found'));
    expect(failure.text).not.toContain('\\`');
    expect(failure.message).toContain('Did you mean "cola"?');
    expect(failure.message).toContain('"ax"');
    expect(hub.requests().map(({ pathname }) => pathname)).toEqual([RECORD_PATH, '/rows', '/size']);
  });

  it('lists valid splits when config exists and split is missing on 404', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, recorded(viewer.refused.unknownConfig));
    hub.answer(SIZE, recorded(viewer.size));

    const failure = await failTool(readRows, { repo_id: REPO, config: 'cola', split: 'TRAIN' });
    expectFailure(failure, refused('config_or_split_not_found'));
    expect(failure.text).not.toContain('\\`');
    expect(failure.message).toContain('Did you mean "train"?');
    expect(failure.message).toContain('"validation"');
  });

  it('validates columns against response features with 0 /info calls and bounds huge column lists', async () => {
    const manyFeatures = Array.from({ length: 60 }, (_, i) => ({
      feature_idx: i,
      name: `col_${i}`,
      type: { dtype: 'string', _type: 'Value' },
    }));
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, json({ features: manyFeatures, rows: [], num_rows_total: 0, partial: false }));

    const failure = await failTool(readRows, {
      repo_id: REPO,
      config: 'default',
      split: 'train',
      columns: ['COL_0', 'missing_col'],
    });
    expectFailure(failure, refused('unknown_column'));
    expect(failure.text).not.toContain('\\`');
    expect(failure.message).toContain('Did you mean "col_0"?');
    expect(failure.message).toContain('and 10 more (60 total)');
    expect(hub.requests().map(({ pathname }) => pathname)).toEqual([RECORD_PATH, '/rows']);
  });
});

describe('search, filter, and viewer failure mapping', () => {
  it('runs /filter with verbatim where quotes and /search with query', async () => {
    const where = '"category"=\'closed_qa\'';
    hub.answer(RECORD_PATH, json({ ...OPEN, sha: viewer.filter.headers['x-revision'] }));
    hub.answer(FILTER, recorded(viewer.filter));
    hub.answer(SEARCH, recorded(viewer.search));

    const filtered = await read({ config: 'default', split: 'train', where, limit: 2 });
    expect(filtered.data).toMatchObject({
      total_count: 1_773,
      next_offset: 2,
      truncated: true,
      columns: ['instruction', 'context', 'response', 'category'],
    });
    expect(filtered.data.rows.map(({ row_idx }) => row_idx)).toEqual([0, 4]);
    expect(hub.requests()[1]?.searchParams.get('where')).toBe(where);

    const searched = await read({
      config: 'default',
      split: 'train',
      query: 'photosynthesis',
      limit: 2,
    });
    expect(searched.data.total_count).toBe(14);
    expect(searched.data.rows.map(({ row_idx }) => row_idx)).toEqual([9_907, 11_884]);
  });

  it.each([
    ['syntax error', viewer.refused.invalidWhereSyntax],
    ['unknown column', viewer.refused.invalidWhereColumn],
  ])('maps 422 InvalidParameter on /filter (%s) to invalid_where', async (_case, reply) => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(FILTER, recorded(reply));
    expectFailure(
      await failTool(readRows, {
        repo_id: REPO,
        config: 'default',
        split: 'train',
        where: 'INVALID',
      }),
      refused('invalid_where'),
    );
  });

  it('maps 503 ResponseNotReady and 25s timeout on /search and /filter to retryable viewer_index_loading', async () => {
    vi.useFakeTimers();
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(FILTER, recorded(viewer.refused.indexLoading));
    const loadingFailure = await failTool(readRows, {
      repo_id: REPO,
      config: 'default',
      split: 'train',
      where: '"category"=\'open_qa\'',
    });
    expectFailure(loadingFailure, refused('viewer_index_loading'));
    expect(loadingFailure.text).not.toContain('\\`');
    expect(loadingFailure.data.retryable).toBe(true);

    hub.answer(SEARCH, never);
    const pending = failTool(readRows, {
      repo_id: REPO,
      config: 'default',
      split: 'train',
      query: 'photosynthesis',
    });
    await vi.advanceTimersByTimeAsync(25_000);
    const timeoutFailure = await pending;
    expectFailure(timeoutFailure, refused('viewer_index_loading'));
    expect(timeoutFailure.text).not.toContain('\\`');
    expect(timeoutFailure.data.retryable).toBe(true);
  });

  it('keeps causeOf wording referencing hfhub_read_rows on plain /rows refusals', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, recorded(viewer.refused.indexLoading));
    const failure = await failTool(readRows, { repo_id: REPO, config: 'default', split: 'train' });
    expectFailure(failure, refused('viewer_unavailable'));
    expect(failure.data.retryable).toBe(true);
    expect(failure.message).toContain('Call hfhub_read_rows again in a few minutes.');

    expect(
      causeOf(
        { code: 'InvalidParameter', why: 'invalid_parameter' },
        { gated: 'no' },
        'hfhub_read_rows',
      ),
    ).toBe('it did not accept one of the request parameters.');
  });

  it('propagates caller cancellation without converting to viewer_index_loading', async () => {
    const caller = new AbortController();
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(FILTER, never);
    const pending = failTool(
      readRows,
      { repo_id: REPO, config: 'default', split: 'train', where: '"a"=1' },
      { signal: caller.signal },
    );
    await vi.waitFor(() => expect(hub.requests()).toHaveLength(2));
    caller.abort(new Error('cancelled'));
    expect(await pending).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it('propagates rate_limited with retryAfter', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, quotaSpent(42));
    const failure = await failTool(readRows, { repo_id: REPO, config: 'main', split: 'test' });
    expectFailure(failure, refused('rate_limited'));
    expect(failure.data.retryAfter).toBe(42);
  });
});

describe('pagination, limits, and notices', () => {
  it('clamps limit > 100 with notice in default mode and rejects in strict mode', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, recorded(viewer.rows));

    const { data } = await read({ config: 'main', split: 'test', limit: 150 });
    expect(hub.requests()[1]?.searchParams.get('length')).toBe('100');
    expect(data.notice).toContain('limit 150 is above the 100-row maximum, so 100 was applied.');

    const strictFailure = await failTool(strictReadRows, {
      repo_id: REPO,
      config: 'main',
      split: 'test',
      limit: 101,
    });
    expect(strictFailure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(strictFailure.message).toContain('limit');
  });

  it('emits distinct notices for offset past end, 0-match filter, 0-match search, and empty split, with no truncated flag', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(ROWS, recorded(viewer.rowsPastEnd));
    const pastEnd = await read({ config: 'main', split: 'test', offset: 999_999 });
    expect(pastEnd.data).toMatchObject({ rows: [], total_count: 1_319 });
    expect(pastEnd.data).not.toHaveProperty('next_offset');
    expect(pastEnd.data).not.toHaveProperty('truncated');
    expect(pastEnd.data.notice).toContain('offset 999999 is past the end (1319 rows total)');
    expect(pastEnd.data.notice).toContain('Set offset to 0');

    hub.answer(FILTER, recorded(viewer.filterZero));
    const zeroFilter = await read({
      config: 'main',
      split: 'test',
      where: '"category"=\'none\'',
    });
    expect(zeroFilter.data).toMatchObject({ rows: [], total_count: 0 });
    expect(zeroFilter.data).not.toHaveProperty('truncated');
    expect(zeroFilter.data.notice).toContain('No rows matched where filter');

    hub.answer(SEARCH, recorded(viewer.filterZero));
    const zeroSearch = await read({ config: 'main', split: 'test', query: 'zzqxjkvmpw' });
    expect(zeroSearch.data.notice).toContain('No rows matched query "zzqxjkvmpw"');

    hub.answer(
      ROWS,
      json({
        features: [{ feature_idx: 0, name: 'x', type: { dtype: 'string', _type: 'Value' } }],
        rows: [],
        num_rows_total: 0,
        partial: false,
      }),
    );
    const emptySplit = await read({ config: 'main', split: 'empty' });
    expect(emptySplit.data.notice).toContain('Split `empty` in configuration `main` has no rows.');
  });

  it('emits partial-index, revision-mismatch, and upstream truncated_cells notices', async () => {
    hub.answer(RECORD_PATH, json({ ...OPEN, sha: 'a'.repeat(40) }));
    hub.answer(ROWS, () =>
      Response.json(
        {
          ...viewer.rowsPartial.body,
          rows: [
            {
              ...viewer.rowsPartial.body.rows[0],
              truncated_cells: ['text'],
            },
          ],
        },
        { headers: viewer.rowsPartial.headers },
      ),
    );

    const { data, blocks } = await read({ config: 'af', split: 'train', limit: 1 });
    expect(data.partial).toBe(true);
    expect(data.rows[0]?.truncated_cells).toEqual(['text']);
    expect(data.notice).toContain('indexed only part of this dataset');
    expect(data.notice).toContain('The dataset viewer read commit');
    expect(data.notice).toContain('truncated 1 cell upstream');
    expect(blocks[0]).toContain('**Viewer truncated:** text');
  });
});

describe('max_cell_chars, surrogate pairs, media URL preservation, and hostile Markdown', () => {
  it('cuts long strings and non-media objects safely on surrogate-pair boundaries', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'emoji_cut', type: { dtype: 'string', _type: 'Value' } },
          { feature_idx: 1, name: 'emoji_exact', type: { dtype: 'string', _type: 'Value' } },
          { feature_idx: 2, name: 'obj_big', type: { text: { dtype: 'string', _type: 'Value' } } },
          { feature_idx: 3, name: 'obj_small', type: { ok: { dtype: 'bool', _type: 'Value' } } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              emoji_cut: 'a😀bc',
              emoji_exact: 'a😀',
              obj_big: { payload: 'x😀yz0123456789' },
              obj_small: { ok: true },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data } = await read({ config: 'default', split: 'train', max_cell_chars: 14 });
    expect(data.rows[0]?.row.emoji_exact).toBe('a😀');
    expect(data.rows[0]?.row.obj_small).toEqual({ ok: true });
    // `{"payload":"x😀` is 15 code units (surrogate pair ends at 15), kept well-formed!
    const objBig = String(data.rows[0]?.row.obj_big ?? '');
    expect(typeof data.rows[0]?.row.obj_big).toBe('string');
    expect(objBig.isWellFormed()).toBe(true);
    expect(data.rows[0]?.cut_cells).toEqual([{ column: 'obj_big', original_chars: 29 }]);

    const tighter = await read({ config: 'default', split: 'train', max_cell_chars: 2 });
    expect(tighter.data.rows[0]?.row.emoji_cut).toBe('a😀');
    expect(tighter.data.rows[0]?.row.emoji_exact).toBe('a😀');
    expect(tighter.data.rows[0]?.cut_cells?.map(({ column }) => column)).toEqual([
      'emoji_cut',
      'obj_big',
      'obj_small',
    ]);
  });

  it('preserves signed image, audio, nested media lists, and media inside structs whole under tiny max_cell_chars', async () => {
    const imgUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    const audioUrl = viewer.rowsAudio.body.rows[0]?.row.audio[0]?.src ?? '';
    const lookalikeUrl =
      'https://datasets-server.huggingface.co.evil.example/cached-assets/a?Expires=1&Signature=fake-very-long-signature-00000000000000000000000000000000000000';

    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'image', type: { _type: 'Image' } },
          { feature_idx: 1, name: 'audio', type: { _type: 'Audio', sampling_rate: 16_000 } },
          {
            feature_idx: 2,
            name: 'gallery',
            type: { _type: 'Sequence', feature: { _type: 'Image' } },
          },
          {
            feature_idx: 3,
            name: 'mixed',
            type: {
              thumb: { _type: 'Image' },
              caption: { dtype: 'string', _type: 'Value' },
            },
          },
          {
            feature_idx: 4,
            name: 'spoof',
            type: { src: { dtype: 'string', _type: 'Value' } },
          },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              image: { src: imgUrl, height: 256, width: 256 },
              audio: [{ src: audioUrl, type: 'audio/flac' }],
              gallery: [
                { src: imgUrl, height: 256, width: 256 },
                { src: imgUrl, height: 128, width: 128 },
              ],
              mixed: {
                thumb: { src: imgUrl, height: 64, width: 64 },
                caption: 'c'.repeat(200),
              },
              spoof: { src: lookalikeUrl },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data, blocks } = await read({ config: 'default', split: 'train', max_cell_chars: 50 });
    const row = data.rows[0]?.row;
    expect(row?.image).toEqual({ src: imgUrl, height: 256, width: 256 });
    expect(row?.audio).toEqual([{ src: audioUrl, type: 'audio/flac' }]);
    expect(row?.gallery).toHaveLength(2);
    const mixed = row?.mixed as { caption: string; thumb: { src: string } } | undefined;
    expect(mixed?.thumb.src).toBe(imgUrl);
    expect(mixed?.caption).toBe('c'.repeat(50));
    // Lookalike host is NOT protected as cached-assets and gets cut.
    expect(typeof row?.spoof).toBe('string');
    expect(String(row?.spoof ?? '')).toHaveLength(50);

    expect(data.rows[0]?.cut_cells?.map(({ column }) => column)).toEqual(['mixed', 'spoof']);
    expect(data.notice).toContain('expire after about 1 hour');
    expect(blocks[0]).toContain(`![image](<${imgUrl}>)`);
    expect(blocks[0]).toContain(`[audio/flac](<${audioUrl}>)`);
  });

  it('does not emit media expiry notice for non-viewer lookalike URLs', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'spoof', type: { src: { dtype: 'string', _type: 'Value' } } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              spoof: { src: 'http://datasets-server.huggingface.co/cached-assets/a?Signature=1' },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );
    const { data } = await read({ config: 'default', split: 'train' });
    expect(data.notice).toBeUndefined();
  });

  it('renders hostile Markdown in column names, text cells, and nested objects inertly', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: HOSTILE_LINE, type: { dtype: 'string', _type: 'Value' } },
          { feature_idx: 1, name: 'multiline', type: { dtype: 'string', _type: 'Value' } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              [HOSTILE_LINE]: HOSTILE_LINE,
              multiline: `${HOSTILE_TEXT}\n\`\`\`\nfence breakout attempt\n\`\`\``,
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data, lines } = await read({ config: 'default', split: 'train' });
    expect(data.columns).toEqual([HOSTILE_LINE, 'multiline']);
    expect(
      lines.some((line) => line.kind === 'fence' && line.text.includes('fence breakout attempt')),
    ).toBe(true);
  });

  it('characterizes pure media objects, plain nested structs, and Markdown notices before edge-case fixes', async () => {
    const imgUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    const audioUrl = viewer.rowsAudio.body.rows[0]?.row.audio[0]?.src ?? '';
    hub.answer(RECORD_PATH, json({ ...OPEN, sha: 'a'.repeat(40) }));
    hub.answer(ROWS, () =>
      Response.json(
        {
          features: [
            { feature_idx: 0, name: 'photo', type: { _type: 'Image' } },
            { feature_idx: 1, name: 'clip', type: { _type: 'Audio' } },
            { feature_idx: 2, name: 'nested', type: { a: { b: { dtype: 'string' } } } },
          ],
          rows: [
            {
              row_idx: 0,
              row: {
                photo: { src: imgUrl, width: 320, height: 240 },
                clip: { src: audioUrl, type: 'audio/wav' },
                nested: { a: { b: 'ok' } },
              },
              truncated_cells: [],
            },
          ],
          num_rows_total: 1,
          partial: false,
        },
        { headers: { 'x-revision': COMMIT } },
      ),
    );

    const { data, blocks } = await read({ config: 'default', split: 'train', max_cell_chars: 40 });
    expect(data.rows[0]?.row).toEqual({
      photo: { src: imgUrl, width: 320, height: 240 },
      clip: { src: audioUrl, type: 'audio/wav' },
      nested: { a: { b: 'ok' } },
    });
    expect(data.rows[0]).not.toHaveProperty('cut_cells');
    expect(blocks[0]).toContain(`![image](<${imgUrl}>) | **Width:** 320 | **Height:** 240`);
    expect(blocks[0]).toContain(`[audio/wav](<${audioUrl}>) | **Type:** audio/wav`);
    // Markdown notices retain inline code spans for commits.
    expect(data.notice).toContain(`commit \`${COMMIT}\``);
    expect(data.notice).toContain('expire after about 1 hour');
  });

  it('enforces max_cell_chars on sibling keys, long type, and non-typed metadata on media objects at top level, in arrays, and in structs while preserving src', async () => {
    const imgUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    const audioUrl = viewer.rowsAudio.body.rows[0]?.row.audio[0]?.src ?? '';
    const huge = 'X'.repeat(500);

    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'top_media', type: { _type: 'Image' } },
          { feature_idx: 1, name: 'long_type', type: { _type: 'Audio' } },
          { feature_idx: 2, name: 'weird_dims', type: { _type: 'Image' } },
          {
            feature_idx: 3,
            name: 'media_list',
            type: { _type: 'Sequence', feature: { _type: 'Image' } },
          },
          {
            feature_idx: 4,
            name: 'nested_media',
            type: { item: { _type: 'Image' }, label: { dtype: 'string', _type: 'Value' } },
          },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              top_media: { src: imgUrl, width: 100, height: 100, huge_notes: huge },
              long_type: { src: audioUrl, type: `audio/${huge}` },
              weird_dims: { src: imgUrl, width: huge, height: { detail: huge } },
              media_list: [
                { src: imgUrl, width: 64, height: 64 },
                { src: imgUrl, width: 64, height: 64, huge_notes: huge },
              ],
              nested_media: {
                item: { src: imgUrl, width: 32, height: 32, huge_notes: huge },
                label: 'short',
              },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data, blocks } = await read({ config: 'default', split: 'train', max_cell_chars: 40 });
    const row = data.rows[0]?.row;

    expect(row?.top_media).toEqual({
      src: imgUrl,
      width: 100,
      height: 100,
      huge_notes: 'X'.repeat(40),
    });
    expect(row?.long_type).toEqual({
      src: audioUrl,
      type: `audio/${'X'.repeat(34)}`,
    });
    const weirdDims = row?.weird_dims as { height: unknown; src: string; width: string };
    expect(weirdDims.src).toBe(imgUrl);
    expect(weirdDims.width).toBe('X'.repeat(40));
    expect(typeof weirdDims.height).toBe('string');
    expect(String(weirdDims.height)).toHaveLength(40);

    const mediaList = row?.media_list as { huge_notes?: string; src: string }[];
    expect(mediaList).toEqual([
      { src: imgUrl, width: 64, height: 64 },
      { src: imgUrl, width: 64, height: 64, huge_notes: 'X'.repeat(40) },
    ]);

    const nestedMedia = row?.nested_media as {
      item: { huge_notes: string; src: string };
      label: string;
    };
    expect(nestedMedia.item.src).toBe(imgUrl);
    expect(nestedMedia.item.huge_notes).toBe('X'.repeat(40));
    expect(nestedMedia.label).toBe('short');

    expect(data.rows[0]?.cut_cells?.map(({ column }) => column)).toEqual([
      'top_media',
      'long_type',
      'weird_dims',
      'media_list',
      'nested_media',
    ]);
    for (const cut of data.rows[0]?.cut_cells ?? []) {
      expect(cut.original_chars).toBeGreaterThan(500);
    }
    expect(data.notice).toContain('5 cells were cut at max_cell_chars (40)');
    expect(data.notice).toContain('expire after about 1 hour');
    expect(blocks[0]).toContain(`![image](<${imgUrl}>)`);
    expect(blocks[0]).toContain('**Column:** top_media.huge_notes');
  });

  it('renders non-typed width/height/type and multiline type on media objects without dropping data or breaking Markdown links', async () => {
    const imgUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    const audioUrl = viewer.rowsAudio.body.rows[0]?.row.audio[0]?.src ?? '';
    const multilineType = 'audio/wav\n### Heading\n```ts\nboom\n```';

    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'non_typed', type: { _type: 'Image' } },
          { feature_idx: 1, name: 'multiline_audio', type: { _type: 'Audio' } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              non_typed: { src: imgUrl, width: '640px', height: null, type: 42 },
              multiline_audio: { src: audioUrl, type: multilineType },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data, blocks, lines } = await read({ config: 'default', split: 'train' });
    expect(data.rows[0]?.row.non_typed).toEqual({
      src: imgUrl,
      width: '640px',
      height: null,
      type: 42,
    });
    expect(data.rows[0]?.row.multiline_audio).toEqual({
      src: audioUrl,
      type: multilineType,
    });
    expect(data.rows[0]).not.toHaveProperty('cut_cells');

    expect(blocks[0]).toContain('**Column:** non_typed.width | **Value:** 640px');
    expect(blocks[0]).toContain('**Column:** non_typed.height | **Value:** null');
    expect(blocks[0]).toContain('**Column:** non_typed.type | **Value:** 42');
    expect(blocks[0]).toContain(`**Media:** [media](<${audioUrl}>)`);
    expect(blocks[0]).toContain('**Column:** multiline_audio.type');
    expect(lines.some((line) => line.kind === 'fence' && line.text === multilineType)).toBe(true);
  });

  it('handles empty media type, unsigned outer media wrapping signed inner media, and control whitespace in cached-asset URLs', async () => {
    const signedUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    const unsignedUrl = 'https://datasets-server.huggingface.co/cached-assets/example-org/ds/a.png';
    const newlineUrl =
      'https://datasets-server.huggingface.co/cached-assets/example-org/ds/a\nb.png?Signature=fake-very-long-signature-00000000000000000000000000000000000000';
    const tabUrl =
      'https://datasets-server.huggingface.co/cached-assets/example-org/ds/a\tb.png?Signature=fake-very-long-signature-00000000000000000000000000000000000000';

    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'empty_type', type: { _type: 'Audio' } },
          { feature_idx: 1, name: 'nested_signed', type: {} },
          { feature_idx: 2, name: 'newline_url', type: { _type: 'Image' } },
          { feature_idx: 3, name: 'tab_url', type: { _type: 'Image' } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              empty_type: { src: unsignedUrl, type: '' },
              nested_signed: { src: unsignedUrl, thumb: { src: signedUrl, width: 16, height: 16 } },
              newline_url: { src: newlineUrl, width: 10, height: 10 },
              tab_url: { src: tabUrl, width: 10, height: 10 },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data, blocks } = await read({ config: 'default', split: 'train', max_cell_chars: 50 });
    expect(blocks[0]).toContain(`**Media:** [media](<${unsignedUrl}>)`);
    expect(blocks[0]).toContain('**Column:** empty_type.type | **Value:** (empty)');
    expect(data.notice).toContain('expire after about 1 hour');
    expect(typeof data.rows[0]?.row.newline_url).toBe('string');
    expect(typeof data.rows[0]?.row.tab_url).toBe('string');
    expect(data.rows[0]?.cut_cells?.map(({ column }) => column)).toEqual([
      'newline_url',
      'tab_url',
    ]);
  });

  it('prevents cache poisoning and enforces max_cell_chars past depth 24 on plain, mixed-media, and __proto__-keyed objects', async () => {
    const imgUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    const nest = (depth: number, leaf: unknown): unknown => {
      let current = leaf;
      for (let i = 0; i < depth; i++) current = { level: current };
      return current;
    };
    const unwrap = (root: unknown, depth: number): Record<string, unknown> => {
      let current = root as Record<string, unknown>;
      for (let i = 0; i < depth; i++) current = current.level as Record<string, unknown>;
      return current;
    };

    const deepPlain = nest(28, { secret: 'original' });
    const deepMediaCut = nest(24, {
      src: imgUrl,
      width: 10,
      height: 10,
      deep_str: 'Z'.repeat(200),
      deep_obj: { payload: 'Q'.repeat(200) },
    });
    const deepMediaUncut = nest(24, {
      src: imgUrl,
      width: 10,
      height: 10,
      deep_small: { tag: 'intact' },
    });
    const protoPayload = JSON.parse('{"__proto__":{"polluted":"safe"},"nested":{"ok":1}}');

    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'deep_plain', type: {} },
          { feature_idx: 1, name: 'deep_media_cut', type: {} },
          { feature_idx: 2, name: 'deep_media_uncut', type: {} },
          { feature_idx: 3, name: 'proto_obj', type: {} },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              deep_plain: deepPlain,
              deep_media_cut: deepMediaCut,
              deep_media_uncut: deepMediaUncut,
              proto_obj: protoPayload,
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const first = await read({ config: 'default', split: 'train', max_cell_chars: 1_000 });
    const firstDeepLeaf = unwrap(first.data.rows[0]?.row.deep_plain, 28);
    expect(firstDeepLeaf.secret).toBe('original');
    // Mutate returned deep objects across both plain and mixed-media branches.
    firstDeepLeaf.secret = 'MUTATED';
    const firstMediaSmall = unwrap(first.data.rows[0]?.row.deep_media_uncut, 24)
      .deep_small as Record<string, unknown>;
    expect(firstMediaSmall.tag).toBe('intact');
    firstMediaSmall.tag = 'MUTATED';

    // Tight max_cell_chars call reads from the same 60s cache: mutations must NOT leak, and depth-25 values must be cut.
    const second = await read({ config: 'default', split: 'train', max_cell_chars: 50 });
    expect(hub.requests()).toHaveLength(2);
    expect(unwrap(first.data.rows[0]?.row.deep_plain, 28).secret).toBe('MUTATED');
    const secondMediaCut = unwrap(second.data.rows[0]?.row.deep_media_cut, 24);
    expect(secondMediaCut.src).toBe(imgUrl);
    expect(secondMediaCut.deep_str).toBe('Z'.repeat(50));
    expect(typeof secondMediaCut.deep_obj).toBe('string');
    expect(String(secondMediaCut.deep_obj)).toHaveLength(50);
    expect(second.data.rows[0]?.cut_cells?.map(({ column }) => column)).toContain('deep_media_cut');

    // Full read again verifies cached deep_plain and deep_media_uncut were never poisoned.
    const third = await read({ config: 'default', split: 'train', max_cell_chars: 1_000 });
    expect(hub.requests()).toHaveLength(2);
    expect(unwrap(third.data.rows[0]?.row.deep_plain, 28).secret).toBe('original');
    expect(
      (unwrap(third.data.rows[0]?.row.deep_media_uncut, 24).deep_small as Record<string, unknown>)
        .tag,
    ).toBe('intact');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('normalizes CRLF and bare CR to LF before measuring or slicing on top-level and nested cell strings', async () => {
    const imgUrl = viewer.rowsImage.body.rows[0]?.row.image.src ?? '';
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'crlf_cell', type: { dtype: 'string', _type: 'Value' } },
          { feature_idx: 1, name: 'cr_cell', type: { dtype: 'string', _type: 'Value' } },
          { feature_idx: 2, name: 'nested_obj', type: {} },
          { feature_idx: 3, name: 'media_extra', type: { _type: 'Image' } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              crlf_cell: 'a\r\nb\r\nc',
              cr_cell: 'line1\rline2',
              nested_obj: { note: 'x\r\ny\rz', arr: ['p\r\nq'] },
              media_extra: { src: imgUrl, width: 10, height: 10, note: 'm\r\nn\ro' },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    // Slice at 4 chars: 'a\r\nb\r\nc' normalizes to 'a\nb\nc' (length 5), cut to 'a\nb\n' with original_chars 5.
    const cut = await read({ config: 'default', split: 'train', max_cell_chars: 4 });
    expect(cut.data.rows[0]?.row.crlf_cell).toBe('a\nb\n');
    expect(cut.data.rows[0]?.cut_cells).toContainEqual({ column: 'crlf_cell', original_chars: 5 });
    expect(cut.data.rows[0]?.row.cr_cell).toBe('line');
    expect(cut.data.rows[0]?.cut_cells).toContainEqual({ column: 'cr_cell', original_chars: 11 });

    // Uncut cached read: zero raw '\r' in structuredContent or content[] across top-level, nested, and media siblings.
    const full = await read({ config: 'default', split: 'train', max_cell_chars: 500 });
    expect(hub.requests()).toHaveLength(2);
    expect(full.data.rows[0]?.row.crlf_cell).toBe('a\nb\nc');
    expect(full.data.rows[0]?.row.cr_cell).toBe('line1\nline2');
    expect(full.data.rows[0]?.row.nested_obj).toEqual({ note: 'x\ny\nz', arr: ['p\nq'] });
    expect(full.data.rows[0]?.row.media_extra).toEqual({
      src: imgUrl,
      width: 10,
      height: 10,
      note: 'm\nn\no',
    });
    expect(JSON.stringify(full.data.rows[0]?.row)).not.toContain('\\r');
    expect(full.blocks.join('\n')).not.toContain('\r');
    expect(full.lines.some((line) => line.kind === 'fence' && line.text === 'a\nb\nc')).toBe(true);
    expect(full.lines.some((line) => line.kind === 'fence' && line.text === 'line1\nline2')).toBe(
      true,
    );
    expect(full.lines.some((line) => line.kind === 'fence' && line.text === 'x\ny\nz')).toBe(true);
  });

  it('rejects cached-asset URLs carrying userinfo so they do not bypass max_cell_chars or render as media', async () => {
    const userinfoUrl =
      'https://user:secret@datasets-server.huggingface.co/cached-assets/ds/pic.png?Expires=1&Signature=fake-very-long-signature-00000000000000000000000000000000000000';
    const userOnlyUrl =
      'https://user@datasets-server.huggingface.co/cached-assets/ds/pic2.png?Signature=fake-very-long-signature-00000000000000000000000000000000000000';

    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [
          { feature_idx: 0, name: 'cred_img', type: { _type: 'Image' } },
          { feature_idx: 1, name: 'user_img', type: { _type: 'Image' } },
        ],
        rows: [
          {
            row_idx: 0,
            row: {
              cred_img: { src: userinfoUrl, width: 100, height: 100 },
              user_img: { src: userOnlyUrl, width: 100, height: 100 },
            },
            truncated_cells: [],
          },
        ],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const { data, blocks } = await read({ config: 'default', split: 'train', max_cell_chars: 50 });
    expect(typeof data.rows[0]?.row.cred_img).toBe('string');
    expect(String(data.rows[0]?.row.cred_img)).toHaveLength(50);
    expect(typeof data.rows[0]?.row.user_img).toBe('string');
    expect(String(data.rows[0]?.row.user_img)).toHaveLength(50);
    expect(data.rows[0]?.cut_cells?.map(({ column }) => column)).toEqual(['cred_img', 'user_img']);
    expect(data.notice).not.toContain('expire after about 1 hour');
    expect(blocks[0]).not.toContain('![image]');
  });

  it('emits a non-contradictory notice when rows is empty at offset 0 with total_count > 0', async () => {
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      ROWS,
      json({
        features: [{ feature_idx: 0, name: 'x', type: { dtype: 'string', _type: 'Value' } }],
        rows: [],
        num_rows_total: 42,
        partial: false,
      }),
      json({
        features: [{ feature_idx: 0, name: 'x', type: { dtype: 'string', _type: 'Value' } }],
        rows: [],
        num_rows_total: 1,
        partial: false,
      }),
    );

    const many = await read({ config: 'main', split: 'train', offset: 0 });
    expect(many.data).toMatchObject({ rows: [], offset: 0, total_count: 42 });
    expect(many.data).not.toHaveProperty('next_offset');
    expect(many.data).not.toHaveProperty('truncated');
    expect(many.data.notice).not.toContain('past the end');
    expect(many.data.notice).not.toContain('Set offset to 0');
    expect(many.data.notice).toContain('42 rows total');

    const one = await read({ config: 'main', split: 'validation', offset: 0 });
    expect(one.data.notice).toContain('1 row total');
    expect(one.data.notice).not.toContain('past the end');
  });

  it('emits zero double-escaped backticks in error content[] across all hfhub_read_rows failure paths', async () => {
    // 1. config_required
    hub.answer(RECORD_PATH, json(OPEN));
    hub.answer(
      SIZE,
      json(
        sizeOf(
          { alpha: ['train', 'test'], beta: ['train'] },
          { failed: ['bad'], pending: ['wait'] },
        ),
      ),
    );
    const configReq = await failTool(readRows, { repo_id: REPO });
    expectFailure(configReq, refused('config_required'));
    expect(configReq.text).not.toContain('\\`');
    expect(configReq.message).toContain('"alpha", "beta"');

    // 2. split_required (reuses cached /size)
    const splitReq = await failTool(readRows, { repo_id: REPO, config: 'alpha' });
    expectFailure(splitReq, refused('split_required'));
    expect(splitReq.text).not.toContain('\\`');
    expect(splitReq.message).toContain('configuration "alpha"');
    expect(splitReq.message).toContain('"train", "test"');

    // 3. failed & pending named configs (reuse cached /size)
    const failedCfg = await failTool(readRows, { repo_id: REPO, config: 'bad' });
    expectFailure(failedCfg, refused('viewer_unavailable'));
    expect(failedCfg.text).not.toContain('\\`');
    expect(failedCfg.message).toContain('Configuration "bad"');

    const pendingCfg = await failTool(readRows, { repo_id: REPO, config: 'wait' });
    expectFailure(pendingCfg, refused('viewer_unavailable'));
    expect(pendingCfg.text).not.toContain('\\`');
    expect(pendingCfg.data.retryable).toBe(true);
    expect(pendingCfg.message).toContain('Configuration "wait"');

    // 4. unknown_column
    hub.answer(
      ROWS,
      json({
        features: [{ feature_idx: 0, name: 'category', type: { dtype: 'string', _type: 'Value' } }],
        rows: [],
        num_rows_total: 0,
        partial: false,
      }),
    );
    const unknownCol = await failTool(readRows, {
      repo_id: REPO,
      config: 'default',
      split: 'train',
      columns: ['CATEGORY'],
    });
    expectFailure(unknownCol, refused('unknown_column'));
    expect(unknownCol.text).not.toContain('\\`');
    expect(unknownCol.message).toContain('Unknown column "CATEGORY"');
    expect(unknownCol.message).toContain('("default"/"train")');
    expect(unknownCol.message).toContain('Did you mean "category"?');

    // 5. invalid_where
    hub.answer(FILTER, recorded(viewer.refused.invalidWhereSyntax));
    const badWhere = await failTool(readRows, {
      repo_id: REPO,
      config: 'default',
      split: 'train',
      where: 'BAD',
    });
    expectFailure(badWhere, refused('invalid_where'));
    expect(badWhere.text).not.toContain('\\`');
    expect(badWhere.message).toContain('("default"/"train")');

    // 6. viewer_unavailable on /rows with unsupported code (plain causeOf)
    hub.answer(
      ROWS,
      new Response('{}', {
        status: 501,
        headers: { 'x-error-code': 'TooBigContentError' },
      }),
    );
    const unsupportedRows = await failTool(readRows, {
      repo_id: REPO,
      config: 'default',
      split: 'other',
    });
    expectFailure(unsupportedRows, refused('viewer_unavailable'));
    expect(unsupportedRows.text).not.toContain('\\`');
    expect(unsupportedRows.message).toContain('(TooBigContentError).');

    // 7. viewer_unavailable on /size with unsupported code (plain causeOf) and fallback 404 without /size
    const otherRepo = 'example-org/other-dataset';
    hub.answer(`/api/datasets/${otherRepo}`, json({ ...OPEN, id: otherRepo }));
    hub.answer(
      SIZE,
      new Response('{}', {
        status: 501,
        headers: { 'x-error-code': 'TooBigContentError' },
      }),
    );
    const unsupportedSize = await failTool(readRows, { repo_id: otherRepo });
    expectFailure(unsupportedSize, refused('viewer_unavailable'));
    expect(unsupportedSize.text).not.toContain('\\`');
    expect(unsupportedSize.message).toContain('(TooBigContentError).');

    hub.answer(ROWS, recorded(viewer.refused.unknownConfig));
    hub.answer(SIZE, new Response('', { status: 500 }), new Response('', { status: 502 }));
    const missingFallback = await failTool(readRows, {
      repo_id: otherRepo,
      config: 'ghost',
      split: 'none',
    });
    expectFailure(missingFallback, refused('config_or_split_not_found'));
    expect(missingFallback.text).not.toContain('\\`');
    expect(missingFallback.message).toContain('configuration "ghost" and split "none"');
  });
});
