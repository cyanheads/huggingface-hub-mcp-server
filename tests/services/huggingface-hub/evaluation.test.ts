/**
 * @fileoverview Tests for benchmark scores: which shapes of the Hub's two answers are read, and what each becomes.
 * @module tests/services/huggingface-hub/evaluation.test
 */

import { describe, expect, it } from 'vitest';
import {
  LeaderboardSchema,
  ModelEvaluationSchema,
  toLeaderboard,
  toModelEvaluation,
} from '@/services/huggingface-hub/evaluation.js';
import evaluationModel from '../../fixtures/huggingface-hub/evaluation-model.json' with {
  type: 'json',
};
import leaderboard from '../../fixtures/huggingface-hub/leaderboard.json' with { type: 'json' };

const readModel = (body: unknown) => toModelEvaluation(ModelEvaluationSchema.parse(body));
const readBoard = (body: unknown) => toLeaderboard(LeaderboardSchema.parse(body));

const ID = 'example-org/example-model';
const SCORED = { data: { dataset: { id: 'example-org/bench', task_id: 'overall' }, value: 1 } };
const ROW = { rank: 1, modelId: ID, value: 1 };
const NULLS = { notes: null, source: null };

describe("a model's results", () => {
  it('does not use a model or file revision as the benchmark revision', () => {
    const evalResults = [{ ...SCORED, revision: 'file' }];
    const model = readModel({ id: ID, sha: 'head', evalResults });
    expect(model.results[0]).not.toHaveProperty('benchmark_revision');
    const board = readBoard([{ ...ROW, revision: 'v1' }]);
    expect(board.rows[0]).not.toHaveProperty('benchmark_revision');
  });

  it('keeps each task’s own revision on the same benchmark', () => {
    const score = (task_id: string, revision: string | null) => ({
      data: { dataset: { id: 'a/b', task_id, revision }, value: 0 },
    });
    const evalResults = [score('a', ' v1 '), score('b', null), score('a', 'refs/pr/22')];
    expect(readModel({ id: ID, evalResults }).results).toStrictEqual([
      { benchmark: 'a/b', task: 'a', benchmark_revision: ' v1 ', value: 0 },
      { benchmark: 'a/b', task: 'b', value: 0 },
      { benchmark: 'a/b', task: 'a', benchmark_revision: 'refs/pr/22', value: 0 },
    ]);
  });

  it('keep the order of the Hub, and count the files it could not read', () => {
    expect(readModel(evaluationModel)).toStrictEqual({
      results: [
        {
          benchmark: 'example-org/movebench',
          benchmark_revision: '385bfb09831f745e6b8cd358456fb4b15c7c2085',
          task: 'overall',
          date: '2026-12-07T06:16:13.000Z',
          value: 0.832249,
          verified: false,
          pull_request: 238,
          notes: 'Public 80-question subset. Scale: 0–1.',
        },
        {
          benchmark: 'Idavidrein/gpqa',
          task: 'diamond',
          date: '2026-10-20',
          value: 80.1,
          verified: false,
          source_name: 'Model Card',
          source_url: 'https://huggingface.co/example-org/example-model',
        },
        {
          benchmark: 'SWE-bench/SWE-bench_Verified',
          task: 'swe_bench_%_resolved',
          date: '2026-11-03',
          value: 62,
          verified: false,
          pull_request: 240,
          source_url: 'https://example.com/runs/7',
        },
      ],
      unreadableFiles: 1,
    });
  });

  it.each([
    ['is left out', { id: ID }],
    ['is null', { id: ID, evalResults: null }],
    ['is empty', { id: ID, evalResults: [] }],
  ])('are none when the list %s', (_case, body) => {
    expect(readModel(body)).toStrictEqual({ results: [], unreadableFiles: 0 });
  });

  it('are none, and counted, when the Hub could read no file', () => {
    const evalResults = [{ error: 'too large' }, { error: '', pullRequest: 2 }];
    expect(readModel({ id: ID, evalResults })).toStrictEqual({ results: [], unreadableFiles: 2 });
  });

  it.each([
    ['left out', SCORED],
    ['null', { verified: null, pullRequest: null, data: { ...SCORED.data, ...NULLS, date: null } }],
    ['null in a source', { data: { ...SCORED.data, source: { name: null, url: null } } }],
  ])('have no field for what is %s', (_case, entry) => {
    expect(readModel({ id: ID, evalResults: [entry] }).results).toStrictEqual([
      { benchmark: 'example-org/bench', task: 'overall', value: 1 },
    ]);
  });

  it('keep a zero and a true', () => {
    const entry = { verified: true, data: { ...SCORED.data, value: 0 } };
    expect(readModel({ id: ID, evalResults: [entry] }).results).toStrictEqual([
      { benchmark: 'example-org/bench', task: 'overall', value: 0, verified: true },
    ]);
  });

  it.each([
    ['an answer that names no model', {}],
    ['a list', []],
    ['an entry with neither a score nor an error', { id: ID, evalResults: [SCORED, {}] }],
    ['a score that is text', { id: ID, evalResults: [{ data: { ...SCORED.data, value: '94%' } }] }],
    [
      'a result without a task',
      { id: ID, evalResults: [{ data: { dataset: { id: 'a/b' }, value: 1 } }] },
    ],
  ])('are not read from %s', (_case, body) => {
    expect(ModelEvaluationSchema.safeParse(body).success).toBe(false);
  });
});

describe('a leaderboard', () => {
  it('has a row for every result, without the profiles of their authors', () => {
    expect(readBoard(leaderboard)).toStrictEqual({
      lowerIsBetter: false,
      rows: [
        {
          rank: 1,
          model_id: ID,
          parameter_count: 179_999_981_459,
          value: 94.44,
          verified: false,
          pull_request: 12,
          notes: 'All 198 items; majority vote over up to 16 samples (temperature=1.0)',
          source_name: 'Model Card',
          source_url: 'https://huggingface.co/example-org/example-model',
        },
        {
          rank: 2,
          model_id: ID,
          parameter_count: 179_999_981_459,
          value: 91.4,
          verified: false,
          source_url: 'https://example.com/runs/8',
        },
        { rank: 3, model_id: 'example-user/derived-model', value: 80.1 },
      ],
    });
  });

  it.each([
    ['every row says so', [true, true], true],
    ['every row says otherwise', [false, false], false],
    ['the rows that say anything agree', [undefined, true, null], true],
    ['two rows differ', [true, false], undefined],
    ['no row says', [undefined, null], undefined],
    ['there is no row', [], undefined],
  ])('says that lower is better as its rows do: %s', (_case, directions, expected) => {
    const board = readBoard(directions.map((lower_is_better) => ({ ...ROW, lower_is_better })));
    expect(board.lowerIsBetter).toBe(expected);
    expect('lowerIsBetter' in board).toBe(expected !== undefined);
    expect(board.rows).toHaveLength(directions.length);
  });

  it('has no field for what is null', () => {
    const nulls = { ...NULLS, lower_is_better: null, num_parameters: null, pullRequest: null };
    expect(readBoard([{ ...ROW, ...nulls, verified: null }])).toStrictEqual({
      rows: [{ rank: 1, model_id: ID, value: 1 }],
    });
  });

  it.each([
    ['an error', { error: 'maintenance' }],
    ['a row without a rank', [{ modelId: ID, value: 1 }]],
    ['a row without a model', [ROW, { rank: 2, value: 1 }]],
    ['a row without a score', [{ rank: 1, modelId: ID }]],
  ])('is not read from %s', (_case, body) => {
    expect(LeaderboardSchema.safeParse(body).success).toBe(false);
  });
});
