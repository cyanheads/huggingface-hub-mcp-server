/**
 * @fileoverview Tests for the configurations, row counts, and columns that hfhub_get_repo reads from the dataset viewer on request, from arguments to both result surfaces against a scripted Hub and viewer. The viewer's answers are recorded ones, cut down.
 * @module tests/tools/dataset-structure.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { causeOf, structureOutput } from '@/mcp-server/tools/dataset-structure.js';
import viewer from '../fixtures/huggingface-hub/dataset-viewer.json' with { type: 'json' };
import leaderboard from '../fixtures/huggingface-hub/leaderboard.json' with { type: 'json' };
import recordDataset from '../fixtures/huggingface-hub/record-dataset.json' with { type: 'json' };
import { shownScores, takeScores } from '../helpers/evaluation-content.js';
import { shownExtras, takeExtras } from '../helpers/record-extras.js';
import {
  type Answer,
  callTool,
  failTool,
  HOSTILE_LINE,
  json,
  movedTo,
  never,
  readMarkdown,
  useHub,
} from '../helpers/tool-harness.js';

const hub = useHub();
const { getRepo } = await hub.load(() => import('@/mcp-server/tools/definitions/get-repo.tool.js'));

const REPO = 'example-org/example';
const PATH = `/api/datasets/${REPO}`;
const VIEWER = 'https://datasets-server.huggingface.co';
const SIZE = `${VIEWER}/size`;
const INFO = `${VIEWER}/info`;
const DATASET = { repo_type: 'dataset', repo_id: REPO };
const ASKED = { ...DATASET, dataset_structure: true };
/** The commit that the viewer's recorded answers are of. */
const COMMIT = 'bcdcba79d07bc864c1c254ccfcedcce55bcc9a8c';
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
const at = (revision: string) => ({ headers: { 'x-revision': revision } });
const { refused } = viewer;

const DECLARED =
  'The author declares dataset_info in the card, which often has columns and row counts: read section 0 with hfhub_read_card. That section can be very long.';
const PARTIAL =
  'The dataset viewer read only a part of this dataset, so row counts can be too low. estimated_row_count is its estimate of the whole; a count without one may be whole or not.';
const PARTIAL_MULTI =
  'The dataset viewer read only a part of this dataset, so row counts can be too low. The aggregate estimated_row_count sums configuration estimates, which can overlap; a count without an estimate may be whole or not.';
const FAILED = 'the read failed. Call hfhub_get_repo again in a minute to retry.';
const OVERLAP =
  "Configurations can overlap, so the sum can count a row more than once. Quote a named configuration's row count.";

/** An answer of `/size`, where a number is a configuration's rows in one split. */
const sizeOf = (
  configs: Record<string, number>,
  {
    failed = [],
    partial = false,
    pending = [],
  }: { failed?: string[]; partial?: boolean; pending?: string[] } = {},
) => {
  const rows = (num_rows: number) => ({ num_rows, estimated_num_rows: null });
  const entries = Object.entries(configs);
  return {
    size: {
      dataset: rows(entries.reduce((sum, [, count]) => sum + count, 0)),
      configs: entries.map(([config, count]) => ({ ...rows(count), config, num_columns: 1 })),
      splits: entries.map(([config, count]) => ({ ...rows(count), config, split: 'train' })),
    },
    partial,
    failed: failed.map((config) => ({ config, split: null })),
    pending: pending.map((config) => ({ config, split: null })),
  };
};

const sent = () =>
  hub
    .requests()
    .map(({ host, pathname, searchParams }) => [
      host + pathname,
      ...['dataset', 'config'].flatMap((name) => searchParams.get(name) ?? []),
    ]);
const VIEWED = 'datasets-server.huggingface.co';

/** Reads a dataset, and checks that both surfaces hold the same structure and notice. */
async function read(args: Record<string, unknown>) {
  const { blocks, data } = await callTool(getRepo, args);
  expect(takeExtras(readMarkdown(blocks[0] ?? '')).extras).toEqual(shownExtras(data));
  if (data.notice !== undefined) expect(blocks.at(-1)).toContain(`> ${data.notice}`);
  return { data, text: blocks[0] ?? '' };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('dataset_structure', () => {
  it('keeps a zero aggregate when the viewer counted multiple empty configurations', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({ all: 0, part: 0 })));
    const { data, text } = await read({ ...ASKED, config_limit: 1 });
    expect(data.dataset_structure).toMatchObject({
      total_count: 2,
      row_count: 0,
      configurations: [{ name: 'all', row_count: 0 }],
    });
    expect(text).toContain('**Sum of rows:** 0');
    expect(text).toContain('**Rows:** 0');
    expect(data.notice).toContain(OVERLAP);
  });

  it('gives configurations and splits with their rows, and the commit they are of', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, recorded(viewer.size));
    const { data, text } = await read(ASKED);
    expect(data.dataset_structure).toStrictEqual({
      revision: COMMIT,
      partial: false,
      row_count: 443_753,
      offset: 0,
      total_count: 3,
      configurations: [
        {
          name: 'ax',
          row_count: 1_104,
          column_count: 4,
          splits: [{ name: 'test', row_count: 1_104 }],
        },
        {
          name: 'cola',
          row_count: 10_657,
          column_count: 3,
          splits: [
            { name: 'train', row_count: 8_551 },
            { name: 'validation', row_count: 1_043 },
            { name: 'test', row_count: 1_063 },
          ],
        },
        {
          name: 'mnli',
          row_count: 431_992,
          column_count: 4,
          splits: [
            { name: 'train', row_count: 392_702 },
            { name: 'validation_matched', row_count: 9_815 },
            { name: 'validation_mismatched', row_count: 9_832 },
            { name: 'test_matched', row_count: 9_796 },
            { name: 'test_mismatched', row_count: 9_847 },
          ],
        },
      ],
      failed_count: 0,
      failed: [],
      pending_count: 0,
      pending: [],
    });
    expect(data).not.toHaveProperty('config_details');
    expect(data.notice).toBe(OVERLAP);
    expect(data).not.toHaveProperty('truncated');
    expect(text).toContain('**Splits:** train 8551, validation 1043, test 1063');
    expect(sent()).toEqual([[`huggingface.co${PATH}`], [`${VIEWED}/size`, REPO]]);
  });

  it('sets estimates beside the counts of a part, and names what failed', async () => {
    hub.answer(PATH, json({ ...OPEN, sha: viewer.sizePartial.headers['x-revision'] }));
    hub.answer(SIZE, recorded(viewer.sizePartial));
    const { data, text } = await read(ASKED);
    expect(data.dataset_structure).toMatchObject({
      partial: true,
      row_count: 81_351,
      estimated_row_count: 239_924,
      total_count: 3,
      failed_count: 1,
      failed: ['Tool-Use'],
    });
    const [code, , search] = data.dataset_structure?.configurations ?? [];
    expect(code).toMatchObject({ row_count: 22_770, estimated_row_count: 45_548 });
    expect(search).not.toHaveProperty('estimated_row_count');
    expect(text).toContain('**Sum of rows:** 81351 | **Sum of estimated rows:** 239924');
    expect(text).toContain(
      '- **Configuration:** Code-Agent | **Rows:** 22770 | **Estimated rows:** 45548',
    );
    expect(text).toContain('train 22770 (estimated 45548)');
    expect(data.notice).toBe(
      `${OVERLAP} Rows are unknown for the configurations that the dataset viewer failed to process (1), and row_count leaves them out. ${PARTIAL_MULTI}`,
    );
    expect(data.notice).not.toContain('estimate of the whole');
  });

  it('adds the columns when there is one configuration', async () => {
    hub.answer(PATH, json({ ...OPEN, sha: viewer.sizeOne.headers['x-revision'] }));
    hub.answer(SIZE, recorded(viewer.sizeOne));
    hub.answer(INFO, recorded(viewer.infoNested));
    const { data } = await read(ASKED);
    expect(data.config_details).toStrictEqual({
      name: 'plain_text',
      revision: '7b6d24c440a36b6815f21b70d25016731768db1f',
      partial: false,
      row_count: 98_169,
      column_count: 5,
      splits: [
        { name: 'train', row_count: 87_599 },
        { name: 'validation', row_count: 10_570 },
      ],
      columns: [
        { name: 'id', type: 'string' },
        { name: 'title', type: 'string' },
        { name: 'context', type: 'string' },
        { name: 'question', type: 'string' },
        { name: 'answers', type: 'struct<text: list<string>, answer_start: list<int32>>' },
      ],
      class_labels: [],
    });
    expect(sent().at(-1)).toEqual([`${VIEWED}/info`, REPO, 'plain_text']);
  });

  it('gives no row count, not 0, and the reason, when the only configuration failed', async () => {
    hub.answer(PATH, json({ ...OPEN, sha: undefined }));
    hub.answer(SIZE, recorded(viewer.sizeAllFailed));
    hub.answer(INFO, recorded(refused.generation));
    const { data } = await read(ASKED);
    expect(data.dataset_structure).toMatchObject({ total_count: 0, failed: ['default'] });
    expect(data.dataset_structure).not.toHaveProperty('row_count');
    expect(data.notice).toBe(
      'Rows are unknown for the configurations that the dataset viewer failed to process (1). The dataset viewer gave no columns of configuration `default`: it does not support the data or failed to process it (`DatasetGenerationError`).',
    );
  });

  it('counts pending configurations apart, and reads no columns while one of two is pending', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({ a: 5 }, { pending: ['b'] })));
    const { data } = await read(ASKED);
    expect(data.dataset_structure).toMatchObject({
      row_count: 5,
      pending_count: 1,
      pending: ['b'],
    });
    expect(data.notice).toBe(
      'Rows are unknown for the configurations that the dataset viewer has yet to process (1), and row_count leaves them out.',
    );
  });

  it('says when the viewer lists nothing at all', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({})));
    const { data } = await read(ASKED);
    expect(data.dataset_structure).not.toHaveProperty('row_count');
    expect(data.notice).toBe('The dataset viewer lists no configurations of this dataset.');
  });

  it('keeps an estimate that is below the count, as the viewer gives it', async () => {
    const size = sizeOf({ dsir: 187_989, full: 679_422 }, { partial: true });
    Object.assign(size.size.dataset, { estimated_num_rows: 802_180 });
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(size));
    const { data } = await read(ASKED);
    expect(data.dataset_structure).toMatchObject({
      row_count: 867_411,
      estimated_row_count: 802_180,
    });
  });

  it('keeps single-configuration estimate wording when only one configuration was counted', async () => {
    const size = sizeOf({ only: 22_770 }, { partial: true, failed: ['broken'], pending: ['soon'] });
    Object.assign(size.size.dataset, { estimated_num_rows: 45_548 });
    Object.assign(size.size.configs[0] ?? {}, { estimated_num_rows: 45_548 });
    Object.assign(size.size.splits[0] ?? {}, { estimated_num_rows: 45_548 });
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(size));
    const { data, text } = await read(ASKED);
    expect(data.dataset_structure).toMatchObject({
      partial: true,
      row_count: 22_770,
      estimated_row_count: 45_548,
      total_count: 1,
      failed_count: 1,
      pending_count: 1,
    });
    expect(text).toContain('**Rows:** 22770 | **Estimated rows:** 45548');
    expect(text).not.toContain('Sum of estimated rows');
    expect(data.notice).toBe(
      `Rows are unknown for the configurations that the dataset viewer failed to process (1) or has yet to process (1), and row_count leaves them out. ${PARTIAL}`,
    );
  });

  it('labels multi-config aggregate estimates as a sum on short and past-end pages', async () => {
    const configs = [
      { config: 'af', num_rows: 1_829_151, num_columns: 3, estimated_num_rows: 2_151_990 },
      { config: 'am', num_rows: 163_025, num_columns: 3, estimated_num_rows: null },
      {
        config: 'multilingual',
        num_rows: 3_210_864,
        num_columns: 3,
        estimated_num_rows: 9_642_685_160,
      },
      ...Array.from({ length: 110 }, (_, index) => ({
        config: `lang_${index}`,
        num_rows: 1_018_303,
        num_columns: 3,
        estimated_num_rows: 94_104_658,
      })),
    ];
    const body = {
      size: {
        dataset: { num_rows: 117_216_380, estimated_num_rows: 19_996_349_590 },
        configs,
        splits: configs.map(({ config, estimated_num_rows, num_rows }) => ({
          config,
          split: 'train',
          num_rows,
          estimated_num_rows,
        })),
      },
      partial: true,
      failed: [],
      pending: [],
    };
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, () => Response.json(body, at(COMMIT)));

    for (const args of [
      { ...ASKED, config_limit: 5 },
      { ...ASKED, config_limit: 1 },
      { ...ASKED, config_limit: 5, config_offset: 200 },
    ]) {
      const { data, text } = await read(args);
      expect(data.dataset_structure).toMatchObject({
        total_count: 113,
        partial: true,
        row_count: 117_216_380,
        estimated_row_count: 19_996_349_590,
      });
      expect(text).toContain('**Sum of rows:** 117216380 | **Sum of estimated rows:** 19996349590');
      if (!('config_offset' in args)) {
        expect(text).toContain(
          '- **Configuration:** af | **Rows:** 1829151 | **Estimated rows:** 2151990',
        );
      }
      expect(data.notice).toContain(OVERLAP);
      expect(data.notice).toContain(PARTIAL_MULTI);
      expect(data.notice).not.toContain('estimate of the whole');
    }
    expect(hub.requests()).toHaveLength(2);
  });

  it('describes aggregate estimated_row_count as a sum of overlapping configurations without changing per-configuration descriptions', () => {
    const structure = structureOutput.dataset_structure.unwrap();
    const configItem = structure.shape.configurations.element;
    const configDetails = structureOutput.config_details.unwrap();
    expect(structureOutput.dataset_structure.description).toContain('estimated_row_count');
    expect(structureOutput.dataset_structure.description).toContain('overlap');
    expect(structure.shape.estimated_row_count.description).toContain('counted configurations');
    expect(structure.shape.estimated_row_count.description).toContain('overlap');
    expect(configItem.shape.estimated_row_count.description).not.toContain(
      'counted configurations',
    );
    expect(configDetails.shape.estimated_row_count.description).not.toContain(
      'counted configurations',
    );
  });

  it('says when the viewer read another commit than the record is of', async () => {
    const OTHER = 'a'.repeat(40);
    hub.answer(PATH, json({ ...OPEN, sha: OTHER }));
    hub.answer(SIZE, recorded(viewer.size));
    expect((await read(ASKED)).data.notice).toBe(
      `${OVERLAP} The dataset viewer read commit \`${COMMIT}\` and this record is of \`${OTHER}\`, so its counts and columns can describe another version.`,
    );
  });
});

describe('config_limit', () => {
  it('advances the two sections independently without paging details or losing warnings', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(`${PATH}/leaderboard`, json(leaderboard));
    hub.answer(SIZE, recorded(viewer.sizePartial));
    hub.answer(INFO, recorded(viewer.infoPartial));
    const args = {
      ...ASKED,
      leaderboard_task: 'main',
      config: 'af',
      config_limit: 1,
      evaluation_limit: 1,
    };
    for (const [config_offset, evaluation_offset, configNext, scoreNext] of [
      [' ', 0, 1, 1],
      ['1', 2, 2, undefined],
      [2, 1, undefined, 2],
      [3, 3, undefined, undefined],
    ] as const) {
      const { data, text } = await read({ ...args, config_offset, evaluation_offset });
      expect(takeScores(readMarkdown(text)).scores).toEqual(shownScores(data));
      expect(data.dataset_structure).toMatchObject({
        total_count: 3,
        offset: Number(config_offset),
        partial: true,
        row_count: 81_351,
        estimated_row_count: 239_924,
      });
      expect(data.dataset_structure?.next_offset).toBe(configNext);
      expect(data.leaderboard).toMatchObject({
        offset: evaluation_offset,
        task: 'main',
        total_count: 3,
        lower_is_better: false,
      });
      expect(data.leaderboard?.next_offset).toBe(scoreNext);
      expect(data.truncated).toBe(configNext || scoreNext ? true : undefined);
      expect(data.config_details?.name).toBe('af');
      expect(text).toContain('**Sum of estimated rows:** 239924');
      expect(data.notice).toContain(OVERLAP);
      expect(data.notice).toContain(PARTIAL_MULTI);
      expect(data.notice).not.toContain('estimate of the whole');
      expect(data.notice).toContain('dataset viewer read commit');
      if (config_offset === 3) {
        expect(data.dataset_structure?.configurations).toEqual([]);
        expect(data.notice).toContain('config_offset to 0');
        expect(data.notice).toContain('evaluation_offset to 0');
      }
    }
    expect(hub.requests()).toHaveLength(4);
  });

  it('keeps the failure of each requested read when both offsets are nonzero', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(`${PATH}/leaderboard`, json({}));
    hub.answer(SIZE, json({}));
    const { data } = await read({
      ...ASKED,
      evaluation_results: true,
      config_offset: 3,
      evaluation_offset: 4,
    });
    expect(data.notice).toContain(FAILED);
    expect(data.notice).toContain('leaderboard could not be read');
    expect(data).not.toHaveProperty('truncated');
    expect(data).not.toHaveProperty('leaderboard');
    expect(data).not.toHaveProperty('dataset_structure');
  });

  it('keeps a genuine empty source distinct from an exhausted page', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(`${PATH}/leaderboard`, json([]));
    hub.answer(SIZE, json(sizeOf({})));
    const { data } = await read({
      ...ASKED,
      evaluation_results: true,
      config_offset: 3,
      evaluation_offset: 4,
    });
    expect(data.notice).toContain('lists no configurations');
    expect(data.notice).toContain('not tagged benchmark:official');
    expect(data).not.toHaveProperty('truncated');
    expect(data.notice).not.toContain(OVERLAP);
  });

  it.each(['failed', 'pending'] as const)('continues through the last %s name', async (kind) => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({ c: 1 }, { [kind]: ['a', 'b', 'd', 'e', 'f'] })));
    for (const [offset, names, next] of [
      [0, ['a', 'b'], 2],
      [2, ['d', 'e'], 4],
      [4, ['f'], undefined],
      [5, [], undefined],
      [12, [], undefined],
    ] as const) {
      const { data, text } = await read({ ...ASKED, config_offset: offset, config_limit: 2 });
      expect(data.dataset_structure).toMatchObject({ offset, [kind]: names, total_count: 1 });
      expect(data.dataset_structure?.configurations).toHaveLength(offset === 0 ? 1 : 0);
      expect(data.dataset_structure?.next_offset).toBe(next);
      expect(data.truncated).toBe(next ? true : undefined);
      expect(text).toContain('**Rows:** 1');
      expect(data.notice).not.toContain(OVERLAP);
      if (next) expect(data.notice).toContain(`config_offset to ${next}`);
      if (offset >= 5) expect(data.notice).toContain('config_offset to 0');
    }
    expect(hub.requests()).toHaveLength(2);
  });

  const names = (kind: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${kind}${index}`);
  const big = sizeOf(Object.fromEntries(names('c', 1_320).map((name) => [name, 1])), {
    failed: names('f', 550),
    pending: names('p', 25),
  });

  it.each([
    [undefined, 25, 25, 25, '1295 of 1320 configurations and 525 of 550 failed configurations'],
    [
      1,
      1,
      1,
      1,
      '1319 of 1320 configurations and 549 of 550 failed configurations and 24 of 25 pending configurations',
    ],
    ['600', 600, 550, 25, '720 of 1320 configurations'],
  ])(
    '%s lists so many of each kind, with all totals',
    async (config_limit, shown, failed, pending, leftOut) => {
      hub.answer(PATH, json(OPEN));
      hub.answer(SIZE, json(big));
      const { data } = await read({ ...ASKED, ...(config_limit && { config_limit }) });
      const structure = data.dataset_structure;
      expect(structure).toMatchObject({
        row_count: 1_320,
        total_count: 1_320,
        failed_count: 550,
        pending_count: 25,
      });
      expect(
        [structure?.configurations, structure?.failed, structure?.pending].map(
          (list) => list?.length,
        ),
      ).toEqual([shown, failed, pending]);
      expect(data.truncated).toBe(true);
      expect(data.notice).toContain(`${leftOut} remain. Set config_offset to ${shown}`);
    },
  );

  it('that reaches the longest list leaves nothing out and says nothing', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(big));
    const { data } = await read({ ...ASKED, config_limit: 1_320 });
    expect(data).not.toHaveProperty('truncated');
    expect(data.notice).not.toContain('left out');
    // The cache keeps the whole list, whatever a call before it showed.
    expect(
      (await read({ ...ASKED, config_limit: 2 })).data.dataset_structure?.configurations,
    ).toHaveLength(2);
    expect(
      (await read({ ...ASKED, config_limit: 9_999 })).data.dataset_structure?.failed,
    ).toHaveLength(550);
    expect(hub.requests()).toHaveLength(2);
  });
});

describe('config', () => {
  it('alone reads the columns, labels, and rows of that configuration with one request', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, recorded(viewer.info));
    const { data, text } = await read({ ...DATASET, config: 'cola' });
    expect(data.config_details).toStrictEqual({
      name: 'cola',
      revision: COMMIT,
      partial: false,
      row_count: 10_657,
      column_count: 3,
      splits: [
        { name: 'train', row_count: 8_551 },
        { name: 'validation', row_count: 1_043 },
        { name: 'test', row_count: 1_063 },
      ],
      columns: [
        { name: 'sentence', type: 'string' },
        { name: 'label', type: 'class label' },
        { name: 'idx', type: 'int32' },
      ],
      class_labels: [{ column: 'label', names: ['unacceptable', 'acceptable'] }],
    });
    expect(data).not.toHaveProperty('dataset_structure');
    expect(data).not.toHaveProperty('notice');
    expect(text).toContain('**Labels of:** label | **Names:** 0: unacceptable; 1: acceptable');
    expect(sent()).toEqual([[`huggingface.co${PATH}`], [`${VIEWED}/info`, REPO, 'cola']]);
  });

  it.each([
    ['spaces around it are dropped', '  cola ', 'cola'],
    ['its case is kept', 'COLA', 'COLA'],
    ['a dash is kept', 'en–fr', 'en–fr'],
    ['quotes are kept', '"cola"', '"cola"'],
    ['spaces inside it are kept', 'a  b', 'a  b'],
  ])('is sent as the viewer names it: %s', async (_case, config, asked) => {
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, recorded(viewer.info));
    expect((await read({ ...DATASET, config })).data.config_details?.name).toBe(asked);
    expect(sent().at(-1)).toEqual([`${VIEWED}/info`, REPO, asked]);
  });

  it('with dataset_structure gets its details even past config_limit, with the estimates', async () => {
    const size = sizeOf({ aa: 1, af: 1_829_151 }, { partial: true });
    Object.assign(size.size.configs[1] ?? {}, { estimated_num_rows: 2_151_990 });
    hub.answer(PATH, json({ ...OPEN, sha: undefined }));
    hub.answer(SIZE, json(size));
    hub.answer(INFO, recorded(viewer.infoPartial));
    const { data } = await read({ ...ASKED, config: 'af', config_limit: 1 });
    expect(data.dataset_structure?.configurations.map(({ name }) => name)).toEqual(['aa']);
    expect(data.config_details).toMatchObject({
      name: 'af',
      partial: true,
      row_count: 1_829_151,
      estimated_row_count: 2_151_990,
    });
    expect(data.config_details?.columns).toContainEqual({
      name: 'timestamp',
      type: 'timestamp[s]',
    });
  });

  it('alone on a part says how to get an estimate', async () => {
    hub.answer(PATH, json({ ...OPEN, sha: undefined }));
    hub.answer(INFO, recorded(viewer.infoPartial));
    expect((await read({ ...DATASET, config: 'af' })).data.notice).toBe(
      'The dataset viewer read only a part of this configuration, so its row counts can be too low. Set dataset_structure to true for an estimate of the whole, where the viewer has one.',
    );
  });

  it('works with a former ID, which the viewer would refuse', async () => {
    hub.answer('/api/datasets/glue', movedTo(PATH));
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, recorded(viewer.size));
    hub.answer(INFO, recorded(viewer.info));
    const { data } = await read({ ...ASKED, repo_id: 'glue', config: 'cola' });
    expect(data).toMatchObject({
      repo_id: REPO,
      requested_id: 'glue',
      config_details: { name: 'cola' },
    });
    expect(
      sent()
        .slice(2)
        .map(([, id]) => id),
    ).toEqual([REPO, REPO]);
  });

  const RULE = 'A configuration name must match exactly, including case';
  const nothing = (config: string) =>
    `The dataset viewer gave no columns of configuration \`${config}\`: it holds nothing under that name.`;

  it.each([
    [
      'alone',
      {},
      undefined,
      `${RULE}: set dataset_structure to true for the names the viewer has.`,
    ],
    [
      'one that differs in case',
      { dataset_structure: true },
      { Cola: 1, cola: 2, x: 3 },
      `${RULE}: the viewer has \`Cola\`, \`cola\`.`,
    ],
    [
      'none like it',
      { dataset_structure: true },
      { x: 3, y: 1 },
      `${RULE}: those the viewer has are in configurations, failed, and pending.`,
    ],
  ])(
    'that the viewer does not know leaves the columns out: %s',
    async (_case, inputs, configs, hint) => {
      hub.answer(PATH, json(OPEN));
      hub.answer(INFO, recorded(refused.unknownConfig));
      if (configs) hub.answer(SIZE, json(sizeOf(configs)));
      const { data } = await read({ ...DATASET, ...inputs, config: 'COLA' });
      expect(data).not.toHaveProperty('config_details');
      expect(data.notice).toBe(`${configs ? `${OVERLAP} ` : ''}${nothing('COLA')} ${hint}`);
    },
  );

  it.each([
    ['is not pointed at beside the names the viewer has', { dataset_structure: true }, ''],
    ['is pointed at when those are not known', {}, ` ${DECLARED}`],
  ])('that is wrong: dataset_info %s', async (_case, inputs, ending) => {
    hub.answer(PATH, json({ ...OPEN, cardData: { dataset_info: {} } }));
    hub.answer(INFO, recorded(refused.unknownConfig));
    if (ending === '') hub.answer(SIZE, json(sizeOf({ x: 1, y: 2 })));
    const { data } = await read({ ...DATASET, ...inputs, config: 'z' });
    expect(data.notice?.endsWith(`.${ending}`)).toBe(true);
    expect(data.notice?.includes(DECLARED)).toBe(ending !== '');
  });

  it('that failed in the viewer is said to have failed, not to be missing or empty', async () => {
    hub.answer(PATH, json({ ...OPEN, sha: undefined }));
    hub.answer(INFO, recorded(refused.emptySplit));
    hub.answer(SIZE, json(sizeOf({ a: 1 }, { failed: ['abi_Latn'] })));
    const { data } = await read({ ...ASKED, config: 'abi_Latn' });
    expect(data).not.toHaveProperty('config_details');
    expect(data.notice).toBe(
      'Rows are unknown for the configurations that the dataset viewer failed to process (1), and row_count leaves them out. The dataset viewer gave no columns of configuration `abi_Latn`: it found the data, or one of the splits, empty (`EmptyDatasetError`).',
    );
  });

  it('of hostile text is inert in the notice and the text', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, recorded(refused.unknownConfig));
    const { data } = await read({ ...DATASET, config: HOSTILE_LINE });
    expect(readMarkdown(data.notice ?? '')[0]?.codes[0]).toBe(HOSTILE_LINE);
  });
});

describe('when the viewer has no answer', () => {
  /** What the record says of the recorded dataset itself, which a viewer that gives nothing must not cost. */
  const BEFORE = {
    repo_type: 'dataset',
    repo_id: recordDataset.id,
    gated: 'no',
    likes: 302,
    size_category: '100K<n<1M',
    formats: ['parquet'],
    main_branch_bytes: 17_730_583,
  };
  const args = { ...ASKED, repo_id: recordDataset.id };
  const gave = (cause: string) => `The dataset viewer gave no row counts: ${cause}`;

  it.each<[string, Answer[], string]>([
    [
      'turned off',
      [recorded(refused.turnedOff)],
      'the author turned it off for this dataset (`NotSupportedDisabledViewerError`).',
    ],
    [
      'a script',
      [recorded(refused.script)],
      'it could not list the configurations, as is common for a dataset that loads with a Python script (`ConfigNamesError`).',
    ],
    [
      'a code of its own',
      [recorded(refused.fileSystem)],
      'it does not support the data or failed to process it (`FileSystemError`).',
    ],
    [
      'not public',
      [recorded(refused.gated)],
      'it says that this dataset is missing or not public.',
    ],
    [
      'renamed',
      [recorded(refused.renamed)],
      'it says that this dataset was just renamed. Call hfhub_get_repo again in a few minutes.',
    ],
    [
      'not ready',
      [
        () =>
          new Response('{}', {
            status: 503,
            headers: { 'x-error-code': 'ResponseNotReady', 'retry-after': '10' },
          }),
      ],
      'it has yet to process the data. Call hfhub_get_repo again in a few minutes.',
    ],
    [
      'a fault, twice',
      [new Response('', { status: 500 }), new Response('', { status: 502 })],
      FAILED,
    ],
    [
      'a spent quota',
      [new Response('', { status: 429, headers: { 'retry-after': '100' } })],
      FAILED,
    ],
    ['another form', [json({ size: {} })], FAILED],
    ['no JSON, twice', [new Response('<html>'), new Response('<html>')], FAILED],
    ['no answer', [never], FAILED],
  ])('the record still comes, with the cause: %s', async (_case, answers, cause) => {
    vi.useFakeTimers();
    hub.answer(`/api/datasets/${recordDataset.id}`, json(recordDataset));
    hub.answer(SIZE, ...answers);
    const pending = callTool(getRepo, args);
    await vi.advanceTimersByTimeAsync(10_000);
    const { data } = await pending;
    expect(data).toMatchObject(BEFORE);
    expect(data).not.toHaveProperty('dataset_structure');
    // The recorded card declares dataset_info.
    expect(data.notice).toBe(`${gave(cause)} ${DECLARED}`);
  });

  it('a gated dataset is said to be gated, once for both reads, without a pointer its card does not earn', async () => {
    hub.answer(PATH, json({ ...OPEN, gated: 'auto' }));
    hub.answer(SIZE, recorded(refused.gated));
    hub.answer(INFO, recorded(refused.gated));
    const { data } = await read({ ...ASKED, config: 'cola' });
    expect(data.notice).toMatch(/^This repository is gated\./);
    expect(data.notice).toContain(
      'The dataset viewer gave no row counts and no columns of configuration `cola`: it refuses gated datasets.',
    );
    expect(data.notice).not.toContain('dataset_info');
  });

  it('one read that fails leaves the other', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, recorded(viewer.size));
    hub.answer(INFO, json({ dataset_info: 'none' }));
    const { data } = await read({ ...ASKED, config: 'cola' });
    expect(data.dataset_structure?.total_count).toBe(3);
    expect(data.notice).toBe(
      `${OVERLAP} The dataset viewer gave no columns of configuration \`cola\`: ${FAILED}`,
    );
  });

  it('a refusal is not kept, so the next call finds what the viewer has since processed', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, recorded(refused.generation), recorded(viewer.size));
    expect((await read(ASKED)).data).not.toHaveProperty('dataset_structure');
    expect((await read(ASKED)).data.dataset_structure?.total_count).toBe(3);
  });

  it('a call still ends within 60 seconds when the record and both reads are as slow as they can be', async () => {
    vi.useFakeTimers();
    const delayed =
      (ms: number, response: () => Response): Answer =>
      () =>
        new Promise((resolve) => setTimeout(() => resolve(response()), ms));
    // The first attempt runs out of its 15 seconds, and the second one just makes it.
    hub.answer(
      PATH,
      never,
      delayed(13_000, () => Response.json(OPEN)),
    );
    hub.answer(
      SIZE,
      delayed(9_900, () => Response.json(sizeOf({ only: 1 }), at(COMMIT))),
    );
    hub.answer(INFO, never);
    let ended = false;
    const pending = callTool(getRepo, ASKED).finally(() => (ended = true));
    await vi.advanceTimersByTimeAsync(28_000);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(ended).toBe(true);
    expect((await pending).data.dataset_structure?.row_count).toBe(1);
  });

  it('a cancelled call fails as cancelled, not as a read that failed', async () => {
    const caller = new AbortController();
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, never);
    const pending = failTool(getRepo, ASKED, { signal: caller.signal });
    await vi.waitFor(() => expect(hub.requests()).toHaveLength(2));
    caller.abort();
    expect(await pending).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('aborted'),
    });
  });
});

describe('what sends nothing to the viewer', () => {
  it.each([
    ['a dataset, unasked', DATASET, undefined],
    [
      'a dataset, with blanks',
      { ...DATASET, dataset_structure: '', config: ' ', config_limit: '' },
      undefined,
    ],
    ['config_limit alone', { ...DATASET, config_limit: 3 }, undefined],
    [
      'a model',
      { repo_type: 'model', repo_id: REPO, dataset_structure: true },
      'dataset_structure applies to datasets only, so it was ignored.',
    ],
    [
      'a Space',
      { repo_type: 'space', repo_id: REPO, config: 'x' },
      'config applies to datasets only, so it was ignored.',
    ],
    [
      'a model, with both',
      { repo_type: 'model', repo_id: REPO, dataset_structure: true, config: 'x' },
      'dataset_structure and config apply to datasets only, so they were ignored.',
    ],
  ])('%s', async (_case, args, notice) => {
    hub.answer(`/api/${args.repo_type}s/${REPO}`, json({ ...OPEN, cardData: { license: 'mit' } }));
    const { data } = await read(args);
    expect(data.notice).toBe(notice);
    expect(hub.requests()).toHaveLength(1);
  });

  it.each([
    [{ ...DATASET, config_limit: 0 }, 'config_limit'],
    [{ ...DATASET, config_offset: -1 }, 'config_offset'],
    [{ ...DATASET, config_offset: 0.5 }, 'config_offset'],
    [{ ...DATASET, dataset_structure: 'yes' }, 'dataset_structure'],
    [{ ...DATASET, config: 'x'.repeat(201) }, 'config'],
  ])('arguments outside the schema: %j', async (args, field) => {
    expect((await failTool(getRepo, args)).text).toContain(field);
    expect(hub.requests()).toEqual([]);
  });
});

describe('long configuration lists', () => {
  const stringFeatures = (count: number, prefix = 'col') =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `${prefix}_${index}`,
        { dtype: 'string', _type: 'Value' },
      ]),
    );
  const labelFeature = (count: number, prefix = 'name') => ({
    _type: 'ClassLabel',
    names: Array.from({ length: count }, (_, index) => `${prefix}_${index}`),
  });
  const infoOf = (
    features: Record<string, unknown>,
    {
      partial = false,
      splits = { train: { num_examples: 10 } },
    }: { partial?: boolean; splits?: Record<string, { num_examples: number }> } = {},
  ) => ({
    dataset_info: { features, splits },
    partial,
  });
  const oneConfigSize = (name: string, numColumns: number, numRows = 10) => ({
    size: {
      dataset: { num_rows: numRows, estimated_num_rows: null },
      configs: [
        { config: name, num_rows: numRows, num_columns: numColumns, estimated_num_rows: null },
      ],
      splits: [{ config: name, split: 'train', num_rows: numRows, estimated_num_rows: null }],
    },
    partial: false,
    failed: [],
    pending: [],
  });
  const shortenedNotice = (lists: string, plural = false) =>
    `${lists} ${plural ? 'hold' : 'holds'} only the first 50 values here; set full_lists to true for all that the Hub gives.`;

  it('keeps 50 columns whole with no shortening notice even though column_count is present', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, json(infoOf(stringFeatures(50))));
    const { data } = await read({ ...DATASET, config: 'wide' });
    expect(data.config_details?.columns).toHaveLength(50);
    expect(data.config_details?.column_count).toBe(50);
    expect(data.config_details).not.toHaveProperty('columns_count');
    expect(data.config_details).not.toHaveProperty('class_labels_count');
    expect(data).not.toHaveProperty('notice');
    expect(data).not.toHaveProperty('truncated');
  });

  it('shortens 51 columns to 50 using existing column_count without setting truncated', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, json(infoOf(stringFeatures(51))));
    const { data } = await read({ ...DATASET, config: 'wide' });
    expect(data.config_details?.columns).toHaveLength(50);
    expect(data.config_details?.columns[0]).toEqual({ name: 'col_0', type: 'string' });
    expect(data.config_details?.columns[49]).toEqual({ name: 'col_49', type: 'string' });
    expect(data.config_details?.column_count).toBe(51);
    expect(data.config_details).not.toHaveProperty('columns_count');
    expect(data.notice).toBe(shortenedNotice('columns'));
    expect(data).not.toHaveProperty('truncated');
  });

  it('shortens a wide single-config dataset in part, then whole, then in part from one cached read', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, () => Response.json(oneConfigSize('sample', 994, 999), at(COMMIT)));
    hub.answer(INFO, () =>
      Response.json(
        infoOf(stringFeatures(994), { splits: { train: { num_examples: 999 } } }),
        at(COMMIT),
      ),
    );

    const first = await read(ASKED);
    expect(first.data.config_details).toMatchObject({
      name: 'sample',
      column_count: 994,
    });
    expect(first.data.config_details?.columns).toHaveLength(50);
    expect(first.data.notice).toBe(shortenedNotice('columns'));
    expect(first.data).not.toHaveProperty('truncated');

    const whole = await read({ ...ASKED, full_lists: true });
    expect(whole.data.config_details?.columns).toHaveLength(994);
    expect(whole.data.config_details?.column_count).toBe(994);
    expect(whole.data).not.toHaveProperty('notice');
    expect(whole.data).not.toHaveProperty('truncated');

    const again = await read({ ...ASKED, full_lists: false });
    expect(again.data).toEqual(first.data);
    expect(sent()).toEqual([
      [`huggingface.co${PATH}`],
      [`${VIEWED}/size`, REPO],
      [`${VIEWED}/info`, REPO, 'sample'],
    ]);
  });

  it('detects column shortening from actual length even when /size num_columns disagrees', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(oneConfigSize('short', 100)));
    hub.answer(INFO, json(infoOf(stringFeatures(10))));
    const shortRes = await read({ ...ASKED, config: 'short' });
    expect(shortRes.data.config_details?.columns).toHaveLength(10);
    expect(shortRes.data).not.toHaveProperty('notice');
  });

  it('shortens >50 columns and reports actual column_count even when /size reports fewer columns', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(oneConfigSize('wide', 1)));
    hub.answer(INFO, json(infoOf(stringFeatures(60))));
    const wideRes = await read({ ...ASKED, config: 'wide' });
    expect(wideRes.data.config_details?.columns).toHaveLength(50);
    expect(wideRes.data.config_details?.column_count).toBe(60);
    expect(wideRes.data.notice).toBe(shortenedNotice('columns'));
  });

  it('leaves dataset_structure paging and truncated untouched by full_lists', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, json(sizeOf({ alpha: 10, wide: 20 })));
    hub.answer(INFO, json(infoOf(stringFeatures(60))));

    const first = await read({ ...ASKED, config: 'wide', config_limit: 1 });
    expect(first.data.dataset_structure?.configurations).toHaveLength(1);
    expect(first.data.dataset_structure?.next_offset).toBe(1);
    expect(first.data.truncated).toBe(true);
    expect(first.data.config_details?.columns).toHaveLength(50);
    expect(first.data.notice).toContain(shortenedNotice('columns'));
    expect(first.data.notice).toContain('1 of 2 configurations remain');

    const whole = await read({ ...ASKED, config: 'wide', config_limit: 1, full_lists: true });
    expect(whole.data.dataset_structure?.configurations).toHaveLength(1);
    expect(whole.data.dataset_structure?.next_offset).toBe(1);
    expect(whole.data.truncated).toBe(true);
    expect(whole.data.config_details?.columns).toHaveLength(60);
    expect(whole.data.notice).not.toContain('full_lists');
    expect(whole.data.notice).toContain('1 of 2 configurations remain');
  });

  it('handles all four class_labels and names length boundary combinations', async () => {
    // 1. <=50 labels, <=50 names (exact cap 50 x 50): neither shortened
    const exactStruct = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [`f${index}`, labelFeature(50, `n${index}`)]),
    );
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, json(infoOf({ nested: exactStruct })));
    const exact = await read({ ...DATASET, config: 'exact' });
    expect(exact.data.config_details?.class_labels).toHaveLength(50);
    expect(exact.data.config_details).not.toHaveProperty('class_labels_count');
    expect(exact.data.config_details?.class_labels[0]?.names).toHaveLength(50);
    expect(exact.data.config_details?.class_labels[0]).not.toHaveProperty('names_count');
    expect(exact.data).not.toHaveProperty('notice');
  });

  it('shortens long class_labels names when class_labels length is <= 50 (ImageNet shape) and keeps cache whole', async () => {
    hub.answer(PATH, json(OPEN));
    hub.answer(SIZE, () => Response.json(oneConfigSize('default', 3, 1_431_167), at(COMMIT)));
    hub.answer(INFO, () =>
      Response.json(
        infoOf({
          image: { _type: 'Image' },
          small: labelFeature(2, 's'),
          label: labelFeature(1_000, 'cls'),
        }),
        at(COMMIT),
      ),
    );

    const first = await read(ASKED);
    expect(first.data.config_details).not.toHaveProperty('class_labels_count');
    expect(first.data.config_details?.class_labels).toEqual([
      { column: 'small', names: ['s_0', 's_1'] },
      {
        column: 'label',
        names: Array.from({ length: 50 }, (_, index) => `cls_${index}`),
        names_count: 1_000,
      },
    ]);
    expect(first.text).not.toContain('Class labels in all');
    expect(first.text).toContain('**Names in all:** 1000');
    expect(first.data.notice).toBe(shortenedNotice('class_labels.names'));
    expect(first.data.notice).not.toContain('[');
    expect(first.data).not.toHaveProperty('truncated');

    const whole = await read({ ...ASKED, full_lists: 'TRUE' });
    expect(whole.data.config_details?.class_labels[1]?.names).toHaveLength(1_000);
    expect(whole.data.config_details?.class_labels[1]).not.toHaveProperty('names_count');
    expect(whole.data).not.toHaveProperty('notice');

    expect((await read({ ...ASKED, full_lists: '' })).data).toEqual(first.data);
    expect(hub.requests()).toHaveLength(3);
  });

  it('shortens >50 class_labels without naming class_labels.names when all kept entries have <=50 names', async () => {
    const nested = Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [
        `f${index}`,
        // Entry 50 is dropped by outer slice; its 80 names must not trigger class_labels.names.
        labelFeature(index === 50 ? 80 : 3, `v${index}`),
      ]),
    );
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, json(infoOf({ nested })));

    const first = await read({ ...DATASET, config: 'labels' });
    expect(first.data.config_details?.columns).toHaveLength(1);
    expect(first.data.config_details?.class_labels).toHaveLength(50);
    expect(first.data.config_details?.class_labels_count).toBe(51);
    for (const entry of first.data.config_details?.class_labels ?? []) {
      expect(entry).not.toHaveProperty('names_count');
    }
    expect(first.text).toContain('**Class labels in all:** 51');
    expect(first.text).not.toContain('Names in all');
    expect(first.data.notice).toBe(shortenedNotice('class_labels'));
    expect(first.data).not.toHaveProperty('truncated');

    const whole = await read({ ...DATASET, config: 'labels', full_lists: true });
    expect(whole.data.config_details?.class_labels).toHaveLength(51);
    expect(whole.data.config_details?.class_labels[50]?.names).toHaveLength(80);
    expect(whole.data.config_details).not.toHaveProperty('class_labels_count');
    expect(whole.data).not.toHaveProperty('notice');
    expect(hub.requests()).toHaveLength(2);
  });

  it('shortens both >50 class_labels and >50 kept names and names each once', async () => {
    const nested = Object.fromEntries(
      Array.from({ length: 55 }, (_, index) => [
        `f${index}`,
        labelFeature(index === 0 ? 60 : index === 2 ? 75 : 3, `n${index}`),
      ]),
    );
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, json(infoOf({ nested })));

    const { data, text } = await read({ ...DATASET, config: 'both' });
    expect(data.config_details?.class_labels).toHaveLength(50);
    expect(data.config_details?.class_labels_count).toBe(55);
    expect(data.config_details?.class_labels[0]).toMatchObject({ names_count: 60 });
    expect(data.config_details?.class_labels[0]?.names).toHaveLength(50);
    expect(data.config_details?.class_labels[1]).not.toHaveProperty('names_count');
    expect(data.config_details?.class_labels[2]).toMatchObject({ names_count: 75 });
    expect(data.config_details?.class_labels[2]?.names).toHaveLength(50);
    expect(text).toContain('**Class labels in all:** 55');
    expect(text).toContain('**Names in all:** 60');
    expect(text).toContain('**Names in all:** 75');
    expect(data.notice).toBe(shortenedNotice('class_labels and class_labels.names', true));
  });

  it('combines shortened languages and config_details lists into one notice while keeping splits, tagsBesideLanguages, and unlisted_card_keys intact', async () => {
    const langs = Array.from({ length: 60 }, (_, index) => `l${index}`);
    const features = {
      ...stringFeatures(51),
      nested: Object.fromEntries(
        Array.from({ length: 52 }, (_, index) => [
          `f${index}`,
          labelFeature(index === 0 ? 55 : 2, `n${index}`),
        ]),
      ),
    };
    const splits = Object.fromEntries(
      Array.from({ length: 55 }, (_, index) => [`split_${index}`, { num_examples: index + 1 }]),
    );
    hub.answer(
      PATH,
      json({
        ...OPEN,
        tags: ['license:mit', ...langs.map((code) => `language:${code}`), 'custom_tag'],
        cardData: { license: 'mit', language: langs, extra_key: 'keep' },
      }),
    );
    hub.answer(INFO, json(infoOf(features, { splits })));

    const { data } = await read({ ...DATASET, config: 'all' });
    expect(data.languages).toHaveLength(50);
    expect(data.languages_count).toBe(60);
    expect(data.tags).toEqual(['license:mit', 'custom_tag']);
    expect(data.unlisted_card_keys).toEqual(['extra_key']);
    expect(data.config_details?.splits).toHaveLength(55);
    expect(data.config_details?.columns).toHaveLength(50);
    expect(data.config_details?.column_count).toBe(52);
    expect(data.config_details?.class_labels).toHaveLength(50);
    expect(data.config_details?.class_labels_count).toBe(52);
    expect(data.config_details?.class_labels[0]?.names_count).toBe(55);
    expect(data.notice).toBe(
      shortenedNotice('languages, columns, class_labels, and class_labels.names', true),
    );
    expect(data).not.toHaveProperty('truncated');
  });

  it('joins three shortened lists with commas and and', async () => {
    const langs = Array.from({ length: 55 }, (_, index) => `l${index}`);
    const features = Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [`c${index}`, labelFeature(2, `v${index}`)]),
    );
    hub.answer(
      PATH,
      json({ ...OPEN, tags: ['license:mit', ...langs.map((code) => `language:${code}`)] }),
    );
    hub.answer(INFO, json(infoOf(features)));

    const { data } = await read({ ...DATASET, config: 'three' });
    expect(data.notice).toBe(shortenedNotice('languages, columns, and class_labels', true));
  });

  it('renders hostile Markdown safely in shortened columns, class_labels, and names', async () => {
    const features = {
      [HOSTILE_LINE]: {
        _type: 'ClassLabel',
        names: Array.from({ length: 51 }, (_, index) => `${HOSTILE_LINE}-${index}`),
      },
      ...Object.fromEntries(
        Array.from({ length: 50 }, (_, index) => [`c${index}`, labelFeature(2, HOSTILE_LINE)]),
      ),
    };
    hub.answer(PATH, json(OPEN));
    hub.answer(INFO, json(infoOf(features)));

    const { data, text } = await read({ ...DATASET, config: 'hostile' });
    expect(data.config_details?.class_labels_count).toBe(51);
    expect(data.config_details?.class_labels[0]?.names_count).toBe(51);
    expect(text).toContain('**Class labels in all:** 51');
    expect(text).toContain('**Names in all:** 51');
  });
});

describe('causeOf', () => {
  const open = { gated: 'no' };
  const gated = { gated: 'auto' };

  it.each([
    [undefined, open, 'the read failed. Call hfhub_get_repo again in a minute to retry.'],
    [
      { why: 'no_access' as const, code: 'ExternalUnauthenticatedError' },
      gated,
      'it refuses gated datasets.',
    ],
    [
      { why: 'no_access' as const, code: 'ExternalUnauthenticatedError' },
      open,
      'it says that this dataset is missing or not public.',
    ],
    [
      { why: 'not_ready' as const, code: 'ResponseNotReady' },
      open,
      'it has yet to process the data. Call hfhub_get_repo again in a few minutes.',
    ],
    [
      { why: 'renamed' as const, code: 'RenamedDatasetError' },
      open,
      'it says that this dataset was just renamed. Call hfhub_get_repo again in a few minutes.',
    ],
    [
      { why: 'unknown' as const, code: 'ResponseNotFound' },
      open,
      'it holds nothing under that name.',
    ],
    [
      { why: 'unsupported' as const, code: 'NotSupportedDisabledViewerError' },
      open,
      'the author turned it off for this dataset (`NotSupportedDisabledViewerError`).',
    ],
    [
      { why: 'unsupported' as const, code: 'CustomViewerError' },
      open,
      'it does not support the data or failed to process it (`CustomViewerError`).',
    ],
  ])('maps %j to its viewer cause phrase', (refusal, record, expected) => {
    expect(causeOf(refusal, record)).toBe(expected);
  });

  it('omits backticks around unsupported viewer codes when format is plain', () => {
    expect(
      causeOf({ why: 'unsupported', code: 'TooBigContentError' }, open, 'hfhub_read_rows', {
        format: 'plain',
      }),
    ).toBe('it does not support the data or failed to process it (TooBigContentError).');
    expect(
      causeOf(
        { why: 'unsupported', code: 'NotSupportedDisabledViewerError' },
        open,
        'hfhub_read_rows',
        { format: 'plain' },
      ),
    ).toBe('the author turned it off for this dataset (NotSupportedDisabledViewerError).');
    // Default markdown format stays unchanged for notices.
    expect(
      causeOf({ why: 'unsupported', code: 'TooBigContentError' }, open, 'hfhub_get_repo'),
    ).toBe('it does not support the data or failed to process it (`TooBigContentError`).');
  });
});
