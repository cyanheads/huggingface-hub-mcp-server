/**
 * @fileoverview Tests for the benchmark scores of hfhub_get_repo, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/evaluation.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import evaluationModel from '../fixtures/huggingface-hub/evaluation-model.json' with {
  type: 'json',
};
import leaderboard from '../fixtures/huggingface-hub/leaderboard.json' with { type: 'json' };
import { shownScores, takeScores } from '../helpers/evaluation-content.js';
import {
  type Answer,
  callTool,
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
const { getRepo } = await hub.load(() => import('@/mcp-server/tools/definitions/get-repo.tool.js'));

const REPO = 'example-org/example';
const MODEL = { repo_type: 'model', repo_id: REPO };
const DATASET = { repo_type: 'dataset', repo_id: REPO };
const SPACE = { repo_type: 'space', repo_id: REPO };
const MODEL_PATH = `/api/models/${REPO}`;
const DATASET_PATH = `/api/datasets/${REPO}`;
const BOARD_PATH = `${DATASET_PATH}/leaderboard`;
const ASKED = { evaluation_results: true };

/** Records that have no notice of their own. */
const OPEN = { id: REPO, gated: false, likes: 3, tags: ['license:mit'] };
const BENCHMARK = { ...OPEN, tags: ['license:mit', 'benchmark:official'] };

const CLAIMS =
  'Scores are claims that anyone can submit by pull request: before relying on one, check verified, pull_request, notes, and its source.';
const RESULTS_FAILED =
  'The evaluation results could not be read. Call hfhub_get_repo again to retry.';
const BOARD_FAILED = 'The leaderboard could not be read. Call hfhub_get_repo again to retry.';
const SCAN_FAILED = 'The security scan could not be read. Call hfhub_get_repo again to retry.';
const TASK_IGNORED = 'leaderboard_task applies to datasets only, so it was ignored.';
const TASK_SOURCES =
  "Task IDs must match exactly. Look for them in the dataset's eval.yaml with hfhub_read_file, or in task of a model's evaluation_results.";
const UNTAGGED =
  'The Hub returned no results, and this dataset is not tagged benchmark:official, as the datasets with a leaderboard are. Find those with hfhub_search_datasets and that tag in tags.';
const partOf = (shown: number, total: number) =>
  `${total - shown} of ${total} results remain. Set evaluation_offset to ${shown} for the next page.`;
const unreadable = (files: number) =>
  `The Hub could not read ${files} of this model's result files. Scores in them are left out.`;

const missing = () => new Response(errors.repoNotFound.body, errors.repoNotFound);
const paths = () => hub.requests().map(({ pathname }) => pathname);
const respond = (answer: Answer, url: URL, signal: AbortSignal) =>
  answer instanceof Response ? answer : answer(url, signal);
const isEvaluation = (url: URL) => url.searchParams.getAll('expand[]').join() === 'evalResults';

/** Answers a model's record and its results, which have one address and differ in what they ask for. */
function answerModel(record: Answer, evaluation: Answer) {
  const either: Answer = (url, signal) =>
    respond(isEvaluation(url) ? evaluation : record, url, signal);
  hub.answer(MODEL_PATH, either, either);
}

function answerDataset(record: Answer, board: Answer) {
  hub.answer(DATASET_PATH, record);
  hub.answer(BOARD_PATH, board);
}

/** Reads a repository, and checks that `content[]` shows the scores and the notice of `structuredContent`. */
async function read(args: Record<string, unknown>) {
  const { blocks, data } = await callTool(getRepo, args);
  const { scores } = takeScores(readMarkdown(blocks[0] ?? ''));
  expect(scores).toEqual(shownScores(data));
  const trailer = (blocks[1] ?? '').split('\n').filter(Boolean);
  expect(trailer.sort()).toEqual([
    ...(data.truncated ? ['**Truncated:** true'] : []),
    ...(data.notice === undefined ? [] : [`> ${data.notice}`]),
  ]);
  return data;
}

const manyResults = (count: number) => ({
  id: REPO,
  evalResults: Array.from({ length: count }, (_, index) => ({
    data: { dataset: { id: `example-org/bench-${index}`, task_id: 'overall' }, value: index },
  })),
});
const manyRows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    rank: index + 1,
    modelId: `example-org/model-${index}`,
    value: count - index,
  }));

afterEach(() => {
  vi.useRealTimers();
});

describe('without the inputs that ask for scores', () => {
  it.each([
    ['model', {}],
    ['dataset', {}],
    ['space', {}],
    ['model', { evaluation_results: false, evaluation_limit: 3, leaderboard_task: ' ' }],
    ['dataset', { evaluation_results: 'false', evaluation_limit: '', leaderboard_task: '' }],
    ['space', { evaluation_results: '', evaluation_limit: 1 }],
  ])('a %s is read with one request, as %j', async (repo_type, inputs) => {
    hub.answer(`/api/${repo_type}s/${REPO}`, json({ ...OPEN, cardData: { license: 'mit' } }));
    const data = await read({ repo_type, repo_id: REPO, ...inputs });
    expect(data).toMatchObject({ repo_id: REPO, licenses: ['mit'] });
    for (const field of ['evaluation_results', 'leaderboard', 'notice']) {
      expect(data).not.toHaveProperty(field);
    }
    expect(hub.requests()).toHaveLength(1);
  });
});

describe("a model's results", () => {
  it.each(['', ' \n ', 31, {}])('keeps the score without a pin for %j', async (revision) => {
    const dataset = { id: 'a/b', task_id: 'overall', revision };
    const evalResults = [{ data: { dataset, value: 0 } }];
    answerModel(json(OPEN), json({ id: REPO, evalResults }));
    const data = await read({ ...MODEL, ...ASKED });
    expect(data.evaluation_results?.results).toStrictEqual([
      { benchmark: 'a/b', task: 'overall', value: 0 },
    ]);
    expect(data.notice).toBe(CLAIMS);
  });

  it('keeps the submitted revision with its score across pages of the same benchmark', async () => {
    const score = (task_id: string, revision?: string) => ({
      data: { dataset: { id: 'a/b', task_id, revision }, value: 1 },
    });
    const evalResults = [score('a', 'v1'), { error: 'bad' }, score('b'), score('a', 'refs/pr/2')];
    answerModel(json({ ...OPEN, sha: 'model' }), json({ id: REPO, evalResults }));
    const revisions = ['v1', undefined, 'refs/pr/2'];
    for (const [evaluation_offset, revision] of revisions.entries()) {
      const page = await read({ ...MODEL, ...ASKED, evaluation_limit: 1, evaluation_offset });
      const result = page.evaluation_results?.results[0];
      expect(result?.benchmark_revision).toBe(revision);
      expect(result?.task).toBe(evaluation_offset === 1 ? 'b' : 'a');
      expect(page.notice).toContain(`${CLAIMS} ${unreadable(1)}`);
    }
    const past = await read({ ...MODEL, ...ASKED, evaluation_limit: 1, evaluation_offset: 3 });
    expect(past.evaluation_results?.results).toEqual([]);
    expect(past.notice).not.toContain(CLAIMS);
    expect(hub.requests()).toHaveLength(2);
  });

  it('counts only scores toward the limit when the first file is unreadable', async () => {
    const { evalResults } = manyResults(3);
    answerModel(json(OPEN), json({ id: REPO, evalResults: [{ error: 'bad' }, ...evalResults] }));
    const data = await read({ ...MODEL, ...ASKED, evaluation_limit: 1 });
    expect(data.evaluation_results).toMatchObject({ total_count: 3, results: [{ value: 0 }] });
    expect(data.notice).toContain(unreadable(1));
  });

  it('have every field the Hub sends, and none it leaves out', async () => {
    answerModel(json(OPEN), json(evaluationModel));
    const data = await read({ ...MODEL, ...ASKED });
    expect(data.evaluation_results).toStrictEqual({
      offset: 0,
      total_count: 3,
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
    });
    expect(data.notice).toBe(`${CLAIMS} ${unreadable(1)}`);
    expect(data).not.toHaveProperty('leaderboard');
    expect(hub.requests()).toHaveLength(2);
  });

  it.each([
    ['25 unless asked', 26, {}, 25],
    ['as many as asked', 26, { evaluation_limit: 1 }, 1],
    ['all at exactly the total', 26, { evaluation_limit: 26 }, 26],
    ['all above the total', 26, { evaluation_limit: 100_000 }, 26],
    ['all of 25', 25, {}, 25],
    ['more than a page of the Hub', 1_500, { evaluation_limit: '1200' }, 1_200],
  ])('are cut to a count: %s', async (_case, total, inputs, shown) => {
    answerModel(json(OPEN), json(manyResults(total)));
    const data = await read({ ...MODEL, ...ASKED, ...inputs });
    expect(data.evaluation_results?.total_count).toBe(total);
    expect(data.evaluation_results?.results.map(({ value }) => value)).toEqual(
      Array.from({ length: shown }, (_, index) => index),
    );
    expect(data.notice).toBe(shown < total ? `${partOf(shown, total)} ${CLAIMS}` : CLAIMS);
    expect(data.truncated).toBe(shown < total ? true : undefined);
  });

  it('are given again under another count without a request', async () => {
    answerModel(json(OPEN), json(manyResults(3)));
    await read({ ...MODEL, ...ASKED, evaluation_limit: 1 });
    const data = await read({ ...MODEL, ...ASKED, evaluation_limit: 2 });
    expect(data.evaluation_results?.results).toHaveLength(2);
    expect(hub.requests()).toHaveLength(2);
  });

  it('are an empty list, without a notice, when it has none', async () => {
    answerModel(json(OPEN), json({ id: REPO }));
    const data = await read({ ...MODEL, ...ASKED });
    expect(data.evaluation_results).toStrictEqual({ offset: 0, total_count: 0, results: [] });
    expect(data).not.toHaveProperty('notice');
  });

  it('are an empty list with the files counted when the Hub could read none', async () => {
    answerModel(json(OPEN), json({ id: REPO, evalResults: [{ error: 'a' }, { error: 'b' }] }));
    const data = await read({ ...MODEL, ...ASKED });
    expect(data.evaluation_results).toStrictEqual({ offset: 0, total_count: 0, results: [] });
    expect(data.notice).toBe(unreadable(2));
  });

  it('are those of the current ID when a former one was asked for', async () => {
    const current = '/api/models/openai-community/gpt2';
    const moved = movedTo(current);
    const either: Answer = (url) =>
      Response.json(isEvaluation(url) ? evaluationModel : { ...OPEN, id: 'openai-community/gpt2' });
    hub.answer('/api/models/gpt2', moved, moved);
    hub.answer(current, either, either);
    const data = await read({ repo_type: 'model', repo_id: 'gpt2', ...ASKED });
    expect(data).toMatchObject({ requested_id: 'gpt2', evaluation_results: { total_count: 3 } });
  });

  it.each([
    ['with the results', ASKED, `${CLAIMS} ${unreadable(1)} ${TASK_IGNORED}`],
    ['alone', {}, TASK_IGNORED],
  ])('say that a leaderboard_task given %s was ignored', async (_case, inputs, notice) => {
    if ('evaluation_results' in inputs) answerModel(json(OPEN), json(evaluationModel));
    else hub.answer(MODEL_PATH, json(OPEN));
    const data = await read({ ...MODEL, ...inputs, leaderboard_task: 'main' });
    expect(data.notice).toBe(notice);
    expect('evaluation_results' in data).toBe('evaluation_results' in inputs);
    expect(paths().every((path) => path === MODEL_PATH)).toBe(true);
  });
});

describe('a leaderboard', () => {
  it('has every field the Hub sends, and none it leaves out', async () => {
    answerDataset(json(BENCHMARK), json(leaderboard));
    const data = await read({ ...DATASET, ...ASKED });
    expect(data.leaderboard).toStrictEqual({
      offset: 0,
      total_count: 3,
      lower_is_better: false,
      rows: [
        {
          rank: 1,
          model_id: 'example-org/example-model',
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
          model_id: 'example-org/example-model',
          parameter_count: 179_999_981_459,
          value: 91.4,
          verified: false,
          source_url: 'https://example.com/runs/8',
        },
        { rank: 3, model_id: 'example-user/derived-model', value: 80.1 },
      ],
    });
    expect(data.notice).toBe(CLAIMS);
    expect(data).not.toHaveProperty('evaluation_results');
  });

  it.each([
    ['evaluation_results alone', ASKED, undefined],
    ['leaderboard_task alone', { leaderboard_task: 'main' }, 'main'],
    ['both', { ...ASKED, leaderboard_task: 'main' }, 'main'],
    [
      'a task pasted with spaces and a line break around it',
      { leaderboard_task: ' v2_3/overall \n' },
      'v2_3/overall',
    ],
    [
      'a task pasted in typographic quotes, with a typographic dash',
      { leaderboard_task: '“gpqa\u2011main”' },
      'gpqa-main',
    ],
    ['a task with a sign', { leaderboard_task: 'swe_bench_%_resolved' }, 'swe_bench_%_resolved'],
    ['a blank task', { ...ASKED, leaderboard_task: '  ' }, undefined],
  ])('is of every model, on the task asked for: %s', async (_case, inputs, task) => {
    answerDataset(json(BENCHMARK), json(leaderboard));
    const data = await read({ ...DATASET, ...inputs });
    expect(data.leaderboard?.task).toBe(task);
    expect('task' in (data.leaderboard ?? {})).toBe(task !== undefined);
    const { searchParams } = hub.requests().find((url) => url.pathname === BOARD_PATH) ?? {};
    expect([...(searchParams ?? [])]).toEqual([
      ['base_model', 'false'],
      ...(task === undefined ? [] : [['task_id', task]]),
    ]);
  });

  it.each([
    ['25 unless asked', 254, {}, 25],
    ['one', 254, { evaluation_limit: 1 }, 1],
    ['all at exactly the total', 254, { evaluation_limit: 254 }, 254],
    ['all above the total', 254, { evaluation_limit: 5_000 }, 254],
  ])('is cut to a count: %s', async (_case, total, inputs, shown) => {
    const rows = manyRows(total).map((row) => ({ ...row, lower_is_better: true }));
    answerDataset(json(BENCHMARK), json(rows));
    const data = await read({ ...DATASET, ...ASKED, ...inputs });
    expect(data.leaderboard).toMatchObject({ total_count: total, lower_is_better: true });
    expect(data.leaderboard?.rows.map(({ rank }) => rank)).toEqual(
      Array.from({ length: shown }, (_, index) => index + 1),
    );
    expect(data.notice).toBe(shown < total ? `${partOf(shown, total)} ${CLAIMS}` : CLAIMS);
    expect(data.truncated).toBe(shown < total ? true : undefined);
  });

  it('takes its direction from every row, not from those shown', async () => {
    const rows = manyRows(2).map((row, index) => ({ ...row, lower_is_better: index === 0 }));
    answerDataset(json(BENCHMARK), json(rows));
    const data = await read({ ...DATASET, ...ASKED, evaluation_limit: 1 });
    expect(data.leaderboard?.rows).toHaveLength(1);
    expect(data.leaderboard).not.toHaveProperty('lower_is_better');
  });

  it.each([
    ['is no benchmark', OPEN, {}, UNTAGGED],
    ['is no benchmark, and a task was named', OPEN, { leaderboard_task: 'main' }, UNTAGGED],
    [
      'has no result for the task',
      BENCHMARK,
      { leaderboard_task: 'Main' },
      `The leaderboard has no result for the task "Main". ${TASK_SOURCES}`,
    ],
    [
      'has none for the task the Hub chose',
      BENCHMARK,
      {},
      `The leaderboard has no result for the task the Hub chose. Another task may have some: pass its ID as leaderboard_task. ${TASK_SOURCES}`,
    ],
  ])('is empty, and says why, when the dataset %s', async (_case, record, inputs, notice) => {
    answerDataset(json(record), json([]));
    const data = await read({ ...DATASET, ...ASKED, ...inputs });
    expect(data.leaderboard).toStrictEqual({
      ...('leaderboard_task' in inputs && { task: inputs.leaderboard_task }),
      offset: 0,
      total_count: 0,
      rows: [],
    });
    expect(data.notice).toBe(notice);
    expect(hub.requests()).toHaveLength(2);
  });

  it.each([
    [
      'task was named',
      { leaderboard_task: 'x' },
      'The leaderboard has no result for the task "x".',
    ],
    [
      'task was left to the Hub',
      ASKED,
      'The leaderboard has no result for the task the Hub chose. Another task may have some: pass its ID as leaderboard_task.',
    ],
  ])(
    'does not send the caller to a file that a gated dataset keeps back, when the %s',
    async (_case, inputs, reason) => {
      answerDataset(json({ ...BENCHMARK, gated: 'manual' }), json([]));
      const data = await read({ ...DATASET, ...inputs });
      expect(data.leaderboard?.total_count).toBe(0);
      expect(data.notice?.slice(data.notice.indexOf('The leaderboard'))).toBe(
        `${reason} Task IDs must match exactly. Look for them in task of a model's evaluation_results.`,
      );
    },
  );

  it('has its rows although the dataset lacks the tag', async () => {
    answerDataset(json(OPEN), json(manyRows(2)));
    const data = await read({ ...DATASET, ...ASKED });
    expect(data.leaderboard?.rows).toHaveLength(2);
    expect(data.notice).toBe(CLAIMS);
  });

  it('escapes a task in its notice', async () => {
    answerDataset(json(BENCHMARK), json([]));
    const { blocks, data } = await callTool(getRepo, {
      ...DATASET,
      leaderboard_task: HOSTILE_LINE,
    });
    expect(data.leaderboard?.task).toBe(HOSTILE_LINE);
    const lines = readMarkdown(blocks.at(-1) ?? '').map((line) => line.text);
    expect(lines.join('\n')).toContain(`for the task "${HOSTILE_LINE}"`);
  });

  it('is read beside the record under a former ID with a namespace', async () => {
    const former = '/api/datasets/former-org/example';
    hub.answer(former, movedTo(DATASET_PATH));
    hub.answer(`${former}/leaderboard`, movedTo(BOARD_PATH));
    answerDataset(json(BENCHMARK), json(leaderboard));
    const data = await read({ repo_type: 'dataset', repo_id: 'former-org/example', ...ASKED });
    expect(data).toMatchObject({ repo_id: REPO, leaderboard: { total_count: 3 } });
  });

  it('is read after the record, under the ID it gives, for a former ID without a namespace', async () => {
    hub.answer('/api/datasets/example', movedTo(DATASET_PATH));
    answerDataset(json(BENCHMARK), json(leaderboard));
    const data = await read({ repo_type: 'dataset', repo_id: 'example', ...ASKED });
    expect(data).toMatchObject({ requested_id: 'example', leaderboard: { total_count: 3 } });
    expect(paths()).toEqual(['/api/datasets/example', DATASET_PATH, BOARD_PATH]);
  });

  it.each<[string, string, startsAtMs: number, givenUpAtMs: number]>([
    ['5 seconds of its own when it has to wait for the record', 'example', 12_000, 17_000],
    ['the time of any request when it runs beside the record', REPO, 0, 30_000],
  ])('has %s', async (_case, repo_id, startsAtMs, givenUpAtMs) => {
    vi.useFakeTimers();
    const slowly = async (answer: Response) => {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
      return answer;
    };
    const signals: AbortSignal[] = [];
    const hangs = (url: URL, signal: AbortSignal) => {
      signals.push(signal);
      return never(url, signal);
    };
    if (repo_id === REPO) {
      hub.answer(DATASET_PATH, () => slowly(Response.json(BENCHMARK)));
      hub.answer(BOARD_PATH, hangs, hangs);
    } else {
      hub.answer(`/api/datasets/${repo_id}`, (url) => slowly(movedTo(DATASET_PATH)(url)));
      hub.answer(DATASET_PATH, json(BENCHMARK));
      hub.answer(BOARD_PATH, hangs);
    }
    let isSettled = false;
    const pending = read({ repo_type: 'dataset', repo_id, ...ASKED }).finally(() => {
      isSettled = true;
    });
    await vi.advanceTimersByTimeAsync(startsAtMs);
    expect(signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(givenUpAtMs - startsAtMs - 1);
    expect(isSettled).toBe(false);
    expect(signals.at(-1)?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(isSettled).toBe(true);
    expect(signals.at(-1)?.aborted).toBe(true);
    const data = await pending;
    expect(data).toMatchObject({ repo_id: REPO, likes: 3, notice: BOARD_FAILED });
    expect(data).not.toHaveProperty('leaderboard');
  });

  it('is not asked for when a dataset without a namespace is missing', async () => {
    hub.answer('/api/datasets/example', missing());
    const failure = await failTool(getRepo, {
      repo_type: 'dataset',
      repo_id: 'example',
      ...ASKED,
    });
    expect(failure.data.reason).toBe('repo_not_found');
    expect(hub.requests()).toHaveLength(1);
  });

  it('is given for a gated benchmark, beside the notice on access', async () => {
    answerDataset(json({ ...BENCHMARK, gated: 'auto' }), json(leaderboard));
    const data = await read({ ...DATASET, ...ASKED });
    expect(data.leaderboard?.total_count).toBe(3);
    expect(data.notice).toMatch(/^This repository is gated\. /);
    expect(data.notice?.endsWith(` ${CLAIMS}`)).toBe(true);
  });
});

describe('a Space', () => {
  const NO_RESULTS = 'Spaces have no evaluation results, so evaluation_results was ignored.';

  it.each([
    [ASKED, NO_RESULTS],
    [{ leaderboard_task: 'main' }, TASK_IGNORED],
    [{ ...ASKED, leaderboard_task: 'main' }, `${NO_RESULTS} ${TASK_IGNORED}`],
  ])('sends no second request for %j, and says so', async (inputs, notice) => {
    hub.answer(`/api/spaces/${REPO}`, json({ id: REPO, cardData: { license: 'mit' } }));
    const data = await read({ ...SPACE, ...inputs });
    expect(data.notice).toBe(notice);
    expect(data).not.toHaveProperty('evaluation_results');
    expect(data).not.toHaveProperty('leaderboard');
    expect(hub.requests()).toHaveLength(1);
  });
});

/** Every way the Hub can fail a read, and whether it is asked a second time. */
const FAILURES: [string, Answer, isRetried: boolean][] = [
  ...[400, 401, 403, 404, 409, 410, 422, 451, 501].map((status): [string, Answer, boolean] => [
    `answers ${status}`,
    () => new Response('', { status }),
    false,
  ]),
  ...[408, 500, 502, 503, 504].map((status): [string, Answer, boolean] => [
    `answers ${status} twice`,
    () => new Response('', { status }),
    true,
  ]),
  ['refuses it for the quota', () => quotaSpent(118), false],
  ['does not know the repository', () => missing(), false],
  ['cannot be reached', () => Promise.reject(new TypeError('fetch failed')), true],
  ['sends something other than JSON', () => new Response('<html>'), true],
  ['sends another shape', json({ results: {} }), false],
  ['redirects to another site', movedTo('https://example.com/x'), false],
  ['never answers', never, true],
];

describe.each([
  ['the results of a model', MODEL, OPEN, RESULTS_FAILED],
  ['a leaderboard', DATASET, BENCHMARK, BOARD_FAILED],
] as const)('a failed read of %s', (_what, repo, record, notice) => {
  it.each(FAILURES)('leaves the record whole when the Hub %s', async (_case, answer, isRetried) => {
    vi.useFakeTimers();
    const isModel = repo === MODEL;
    let failures = 0;
    const fails: Answer = (url, signal) => {
      if (isModel && !isEvaluation(url)) return Response.json(record);
      failures += 1;
      return respond(answer, url, signal);
    };
    const times = isRetried ? [fails, fails] : [fails];
    if (isModel) hub.answer(MODEL_PATH, fails, ...times);
    else {
      hub.answer(DATASET_PATH, json(record));
      hub.answer(BOARD_PATH, ...times);
    }
    const pending = read({ ...repo, ...ASKED });
    await vi.advanceTimersByTimeAsync(30_000);
    const data = await pending;
    expect(data).toMatchObject({ repo_id: REPO, likes: 3, licenses: ['mit'], notice });
    expect(data).not.toHaveProperty('evaluation_results');
    expect(data).not.toHaveProperty('leaderboard');
    expect(failures).toBe(isRetried ? 2 : 1);
  });

  it('is not kept, so the next call reads it alone', async () => {
    const refused: Answer = () => new Response('', { status: 403 });
    if (repo === MODEL) answerModel(json(record), refused);
    else answerDataset(json(record), refused);
    expect((await read({ ...repo, ...ASKED })).notice).toBe(notice);
    hub.answer(
      repo === MODEL ? MODEL_PATH : BOARD_PATH,
      json(repo === MODEL ? evaluationModel : leaderboard),
    );
    const data = await read({ ...repo, ...ASKED });
    expect((data.evaluation_results ?? data.leaderboard)?.total_count).toBe(3);
    expect(hub.requests()).toHaveLength(3);
  });

  it('is told beside a failed scan, each in its own words', async () => {
    const refused: Answer = () => new Response('', { status: 403 });
    if (repo === MODEL) answerModel(json(record), refused);
    else answerDataset(json(record), refused);
    hub.answer(`/api/${repo.repo_type}s/${REPO}/scan`, new Response('', { status: 403 }));
    const data = await read({ ...repo, ...ASKED, security_scan: true });
    expect(data).toMatchObject({ likes: 3, notice: `${SCAN_FAILED} ${notice}` });
    expect(data).not.toHaveProperty('security_scan');
  });

  it('does not hide that the repository is missing', async () => {
    if (repo === MODEL) answerModel(missing(), missing());
    else answerDataset(missing(), missing());
    expect((await failTool(getRepo, { ...repo, ...ASKED })).data.reason).toBe('repo_not_found');
  });
});

describe('text that submitters write', () => {
  const claim = { notes: HOSTILE_TEXT, verified: true, pullRequest: 1 };
  const source = (url: string) => ({ name: HOSTILE_TEXT, url });
  const ADDRESS = 'https://example.com/a (b)/<c>\\d?e=*f*&amp;g=[h]_i_';

  it.each([ADDRESS, 'javascript:alert(1)', HOSTILE_LINE, ''])(
    'is unchanged on both surfaces of a result, with the source %j',
    async (url) => {
      const dataset = { id: HOSTILE_TEXT, task_id: HOSTILE_TEXT, revision: HOSTILE_TEXT };
      const data = { dataset, value: 1, date: HOSTILE_TEXT, notes: HOSTILE_TEXT };
      const evalResults = [{ ...claim, data: { ...data, source: source(url) } }];
      answerModel(json(OPEN), json({ id: REPO, evalResults }));
      expect((await read({ ...MODEL, ...ASKED })).evaluation_results?.results).toStrictEqual([
        {
          benchmark: HOSTILE_TEXT,
          benchmark_revision: HOSTILE_TEXT,
          task: HOSTILE_TEXT,
          date: HOSTILE_TEXT,
          value: 1,
          verified: true,
          pull_request: 1,
          notes: HOSTILE_TEXT,
          source_name: HOSTILE_TEXT,
          source_url: url,
        },
      ]);
    },
  );

  it('is unchanged on both surfaces of a leaderboard', async () => {
    const row = { rank: 1, modelId: HOSTILE_TEXT, value: 1, ...claim, source: source(ADDRESS) };
    answerDataset(json(BENCHMARK), json([row]));
    const data = await read({ ...DATASET, leaderboard_task: HOSTILE_LINE });
    expect(data.leaderboard).toMatchObject({
      task: HOSTILE_LINE,
      rows: [{ model_id: HOSTILE_TEXT, notes: HOSTILE_TEXT, source_url: ADDRESS }],
    });
  });
});

describe('arguments', () => {
  it.each(['model', 'dataset'] as const)('walks a %s across cached score pages', async (type) => {
    if (type === 'model') answerModel(json(OPEN), json(manyResults(53)));
    else answerDataset(json(BENCHMARK), json(manyRows(53)));
    const args =
      type === 'model' ? { ...MODEL, ...ASKED } : { ...DATASET, leaderboard_task: 'main' };
    for (const [start, first, length, next] of [
      ['', 0, 25, 25],
      ['25', 25, 25, 50],
      [50, 50, 3, undefined],
      [53, 53, 0, undefined],
      [100, 100, 0, undefined],
    ] as const) {
      const data = await read({ ...args, evaluation_offset: start });
      const page = data.evaluation_results ?? data.leaderboard;
      expect(page).toMatchObject({ total_count: 53, offset: first });
      expect(page?.next_offset).toBe(next);
      expect(data.truncated).toBe(next ? true : undefined);
      const indices =
        data.evaluation_results?.results.map(({ value }) => value) ??
        data.leaderboard?.rows.map(({ rank }) => rank - 1);
      expect(indices).toEqual(Array.from({ length }, (_, index) => first + index));
      if (next) expect(data.notice).toContain(`evaluation_offset to ${next}`);
      if (length) expect(data.notice).toContain(CLAIMS);
      else {
        expect(data.notice).toContain('evaluation_offset to 0');
        expect(data.notice).not.toContain('has no result');
      }
    }
    expect(hub.requests()).toHaveLength(2);
  });

  it.each([MODEL, DATASET, SPACE])('ignores both offsets alone on $repo_type', async (args) => {
    hub.answer(`/api/${args.repo_type}s/${REPO}`, json({ ...OPEN, cardData: { license: 'mit' } }));
    const data = await read({ ...args, evaluation_offset: 1, config_offset: 2 });
    expect(data.notice).toContain('evaluation_offset was ignored');
    expect(data.notice).toContain('config_offset was ignored');
    expect(hub.requests()).toHaveLength(1);
  });

  it.each([
    [{ evaluation_offset: -1 }, 'evaluation_offset'],
    [{ evaluation_offset: 2.5 }, 'evaluation_offset'],
    [{ evaluation_limit: 0 }, 'evaluation_limit'],
    [{ evaluation_limit: 1.5 }, 'evaluation_limit'],
    [{ evaluation_limit: 'all' }, 'evaluation_limit'],
    [{ evaluation_results: 'yes' }, 'evaluation_results'],
    [{ leaderboard_task: 'x'.repeat(201) }, 'leaderboard_task'],
  ])('are refused without a request: %j', async (inputs, field) => {
    const failure = await failTool(getRepo, { ...DATASET, ...inputs });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(field);
    expect(hub.requests()).toEqual([]);
  });
});
