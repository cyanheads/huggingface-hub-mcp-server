/**
 * @fileoverview Tests for hfhub_list_refs, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/list-refs.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import recordedRefs from '../fixtures/huggingface-hub/refs.json' with { type: 'json' };
import {
  advertisedInput,
  callList,
  callTool,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  quotaSpent,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const PATH = '/api/datasets/example-org/example-data/refs';
const ARGS = { repo_type: 'dataset', repo_id: 'example-org/example-data' };

const hub = useHub();
const importTool = () => import('@/mcp-server/tools/definitions/list-refs.tool.js');
const { listRefs } = await hub.load(importTool);
const strict = await hub.load(importTool, { clampLimits: false });

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_name_filter:
    'Pass a visible name fragment in name_contains, or omit it to list all entries.',
  invalid_repo_id:
    'Pass repo_id as namespace/name, exactly as hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces returns it, with the matching repo_type.',
  repo_not_found:
    'Check repo_type and the spelling, or find the repository with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces. Private repositories are never returned.',
  repo_disabled:
    'Hugging Face has disabled this repository. Choose another with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces.',
  repo_gated:
    'This server cannot read the branches and tags of a gated repository. Call hfhub_get_repo for the current commit, or pass a revision you already know to hfhub_list_files.',
  invalid_cursor:
    'Repeat hfhub_list_refs with the same arguments that returned this cursor, or omit cursor to start from the first page.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_list_refs again with the same arguments.',
} as const;

const refused = (reason: keyof typeof RECOVERY) => ({
  code: JsonRpcErrorCode.ValidationError,
  reason,
  recovery: RECOVERY[reason],
});

/** What `content[]` must show for a ref. */
const shown = (ref: object) => ({
  title: '',
  fields: shownAs(ref, { kind: 'Kind', name: 'Name', revision: 'Revision', commit: 'Commit' }),
  prose: [],
});

const movedTo = (location: string) => new Response(null, { status: 307, headers: { location } });

const commitOf = (index: number) => index.toString(16).padStart(40, '0');

/** `count` made-up branches, named as training checkpoints are: `step-0` onward. */
const checkpoints = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    name: `step-${index}`,
    ref: `refs/heads/step-${index}`,
    targetCommit: commitOf(index),
  }));

const namesOf = ({ refs }: { refs: { name: string }[] }) => refs.map(({ name }) => name);

afterEach(() => {
  vi.useRealTimers();
});

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(listRefs).toMatchObject({
      name: 'hfhub_list_refs',
      title: 'List repository refs',
      description:
        "List the branches and tags of a public model, dataset, or Space on the Hugging Face Hub with the commit each points to, plus copies the Hub converted, such as a dataset's Parquet version. Training checkpoints and quantized variants are often kept as branches. Filter by words in the name with name_contains. Pass a returned revision to hfhub_list_files, hfhub_read_card, or hfhub_read_file. Pull request refs are left out. Not available for gated repositories.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(listRefs.errors?.map((entry) => [entry.reason, entry.recovery]) ?? []),
    ).toEqual(RECOVERY);
  });

  it.each([
    ['by default', listRefs],
    ['in strict mode', strict.listRefs],
  ])('advertises its inputs, and no maximum on limit, %s', (_mode, tool) => {
    const { properties, ...root } = advertisedInput(tool);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      required: ['repo_type', 'repo_id'],
      additionalProperties: false,
    });
    const text = { type: 'string' };
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      repo_type: described({ ...text, enum: ['model', 'dataset', 'space'] }),
      repo_id: described(text),
      name_contains: described({ ...text, maxLength: 200 }),
      limit: described({ type: 'integer', minimum: 1, default: 25 }),
      cursor: described({ ...text, maxLength: 6_000 }),
    });
  });
});

describe('repository', () => {
  it.each([
    ['model', '/api/models/example-org/example/refs'],
    ['dataset', '/api/datasets/example-org/example/refs'],
    ['space', '/api/spaces/example-org/example/refs'],
  ])('reads the refs of a %s with one request', async (repo_type, path) => {
    hub.answer(path, json(recordedRefs));
    const { content, data } = await callList(listRefs, {
      repo_type,
      repo_id: 'example-org/example',
    });
    expect(hub.requests().map(({ href }) => href)).toEqual([`https://huggingface.co${path}`]);
    expect(data).toMatchObject({ repo_type, repo_id: 'example-org/example' });
    expect(data).not.toHaveProperty('requested_id');
    expect(content.opening).toEqual({ Type: repo_type, Repository: 'example-org/example' });
  });

  it.each([
    [{ repo_type: 'Datasets', repo_id: ' example-org/example-data ' }],
    [{ repo_type: 'dataset', repo_id: 'datasets/example-org/example-data' }],
    [
      {
        repo_type: 'DATASET',
        repo_id: 'https://huggingface.co/datasets/example-org/example-data',
      },
    ],
    [{ repo_type: 'dataset', repo_id: 'huggingface.co/datasets/example-org/example-data' }],
    [{ repo_type: 'dataset', repo_id: 'hf://datasets/example-org/example-data' }],
    [{ repo_type: 'dataset', repo_id: '\u201cexample\u2011org/example\u2013data\u201d' }],
  ])('takes another spelling of the address: %j', async (args) => {
    hub.answer(PATH, json(recordedRefs));
    const { data } = await callList(listRefs, args);
    expect(data).toMatchObject(ARGS);
    expect(data).not.toHaveProperty('requested_id');
  });

  it.each(['https://huggingface.co/old-gpt', '\u201cold\u2011gpt\u201d'])(
    'gives the ID it read in %j, not the text, as requested_id',
    async (repo_id) => {
      hub.answer('/api/models/old-gpt/refs', movedTo('/api/models/openai-community/gpt2/refs'));
      hub.answer('/api/models/openai-community/gpt2/refs', json(recordedRefs));
      const { data } = await callList(listRefs, { repo_type: 'model', repo_id });
      expect(data).toMatchObject({ repo_id: 'openai-community/gpt2', requested_id: 'old-gpt' });
    },
  );

  it.each([
    ['model', 'gpt2', 'openai-community/gpt2'],
    ['dataset', 'Example-Org/Example-Data', 'example-org/example-data'],
    ['space', 'example-user/old-demo', 'example-user/speech-demo'],
  ])('gives the current ID of a %s asked for as %s', async (repo_type, requested_id, repo_id) => {
    const current = `/api/${repo_type}s/${repo_id}/refs`;
    hub.answer(`/api/${repo_type}s/${requested_id}/refs`, movedTo(current));
    hub.answer(current, json(recordedRefs));
    const { content, data } = await callList(listRefs, { repo_type, repo_id: requested_id });
    expect(data).toMatchObject({ repo_type, repo_id, requested_id });
    expect(content.opening).toEqual({
      Type: repo_type,
      Repository: repo_id,
      'Requested as': requested_id,
    });
  });
});

describe('refs', () => {
  it('gives branches, then tags, then conversions, and no pull request', async () => {
    hub.answer(PATH, json(recordedRefs));
    const { content, data } = await callList(listRefs, ARGS);
    expect(data).toStrictEqual({
      ...ARGS,
      refs: [
        {
          kind: 'branch',
          name: 'main',
          revision: 'main',
          commit: '9bb295ddab0e05d785b879661af7260fed5140fc',
        },
        {
          kind: 'branch',
          name: 'v1.4.0',
          revision: 'v1.4.0',
          commit: '9bb295ddab0e05d785b879661af7260fed5140fc',
        },
        {
          kind: 'branch',
          name: 'all_domains',
          revision: 'all_domains',
          commit: '92cebbbeb6fc3380542237685e65e865e20fb0cc',
        },
        {
          kind: 'tag',
          name: 'v1.0',
          revision: 'v1.0',
          commit: '042ac03070484d97ab32e6899e1c2b571b2e9c38',
        },
        {
          kind: 'tag',
          name: 'release/2024-05',
          revision: 'release/2024-05',
          commit: 'a181cbce2235822aadc22d8d5851e15525dde59e',
        },
        {
          kind: 'convert',
          name: 'parquet',
          revision: 'refs/convert/parquet',
          commit: 'd444460ff46a21b96ed31d03254d032d8fd2ce7c',
        },
      ],
      totalCount: 6,
    });
    expect(content.rows).toEqual(data.refs.map(shown));
  });

  it('writes its own fields, one line for each ref, and the line for the next page', async () => {
    hub.answer(PATH, json(recordedRefs));
    const { blocks, data } = await callTool(listRefs, { ...ARGS, name_contains: 'a', limit: 3 });
    expect(blocks[0]).toBe(
      [
        '**Type:** dataset | **Repository:** example-org/example-data',
        '',
        '- **Kind:** branch | **Name:** main | **Revision:** `main` | **Commit:** `9bb295ddab0e05d785b879661af7260fed5140fc`',
        '- **Kind:** branch | **Name:** all_domains | **Revision:** `all_domains` | **Commit:** `92cebbbeb6fc3380542237685e65e865e20fb0cc`',
        '- **Kind:** tag | **Name:** release/2024-05 | **Revision:** `release/2024-05` | **Commit:** `a181cbce2235822aadc22d8d5851e15525dde59e`',
        '',
        `Next page: same arguments, with cursor \`${data.next_cursor}\``,
      ].join('\n'),
    );
    expect(blocks[1]?.trim()).toBe('**4 total**');
  });

  it.each([
    ['a kind is missing', { branches: checkpoints(1) }, ['step-0']],
    ['a kind is null', { branches: null, tags: checkpoints(1), converts: null }, ['step-0']],
    ['every kind is empty', { branches: [], tags: [], converts: [] }, []],
  ])('gives what there is when %s', async (_case, answer, names) => {
    hub.answer(PATH, json(answer));
    const { content, data } = await callList(listRefs, ARGS);
    expect(namesOf(data)).toEqual(names);
    expect(data.totalCount).toBe(names.length);
    expect(content.rows).toEqual(data.refs.map(shown));
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('carries text that looks like Markdown unchanged in every field', async () => {
    const hostile = (text: string) => ({ name: text, ref: `${text} ref`, targetCommit: text });
    hub.answer(
      PATH,
      json({
        branches: [hostile(HOSTILE_LINE)],
        tags: checkpoints(1),
        converts: [hostile(HOSTILE_TEXT)],
      }),
    );
    const { content, data } = await callList(listRefs, ARGS);
    expect(data.refs).toStrictEqual([
      { kind: 'branch', name: HOSTILE_LINE, revision: HOSTILE_LINE, commit: HOSTILE_LINE },
      { kind: 'tag', name: 'step-0', revision: 'step-0', commit: commitOf(0) },
      {
        kind: 'convert',
        name: HOSTILE_TEXT,
        revision: `${HOSTILE_TEXT} ref`,
        commit: HOSTILE_TEXT,
      },
    ]);
    expect(content.rows).toEqual(data.refs.map(shown));
  });
});

describe('name_contains', () => {
  it.each(['\u0301', ' \u0301 \u0308 '])(
    'refuses %j before fetching refs',
    async (name_contains) => {
      expectFailure(
        await failTool(listRefs, { ...ARGS, name_contains }),
        refused('invalid_name_filter'),
      );
      expect(hub.requests()).toEqual([]);
    },
  );

  it.each([
    ['part of a name', 'v1', ['v1.4.0', 'v1.0']],
    ['a dot beside a combining mark', '.\u0301', ['v1.4.0', 'v1.0']],
    ['any case', 'MAIN', ['main', 'all_domains']],
    ['every word, in any order', '05 release', ['release/2024-05']],
    ['words on two lines', 'release\n2024', ['release/2024-05']],
    ['the name of a conversion', 'parquet', ['parquet']],
    ['a pasted dash and quotes', '\u201crelease\u201d 2024\u201105', ['release/2024-05']],
    [
      'everything when it is blank',
      ' ',
      ['main', 'v1.4.0', 'all_domains', 'v1.0', 'release/2024-05', 'parquet'],
    ],
  ])('matches %s', async (_case, name_contains, names) => {
    hub.answer(PATH, json(recordedRefs));
    const { data } = await callList(listRefs, { ...ARGS, name_contains });
    expect(namesOf(data)).toEqual(names);
    expect(data.totalCount).toBe(names.length);
    expect(data).not.toHaveProperty('notice');
  });

  it.each([
    ['one word is in no name', 'main nightly'],
    ['only a commit holds it', '9bb295dd'],
    ['only a pull request has it', '92'],
  ])('says that nothing matched when %s, and how many refs there are', async (_case, words) => {
    hub.answer(PATH, json(recordedRefs));
    const { content, data } = await callList(listRefs, { ...ARGS, name_contains: words });
    expect(data).toEqual({
      ...ARGS,
      refs: [],
      totalCount: 0,
      notice: `No branch or tag name contains "${words}". Call hfhub_list_refs without name_contains to list all 6.`,
    });
    expect(content.rows).toEqual([]);
  });

  it('escapes caller text in the notice', async () => {
    hub.answer(PATH, json(recordedRefs));
    const { data } = await callList(listRefs, { ...ARGS, name_contains: '`a` [b](c) | <d>' });
    expect(data.notice).toBe(
      'No branch or tag name contains "\\`a\\` \\[b\\](c) \\| \\<d>". Call hfhub_list_refs without name_contains to list all 6.',
    );
  });
});

describe('pages', () => {
  it('gives 25 refs by default, the full count, and a cursor', async () => {
    hub.answer(PATH, json({ branches: checkpoints(60) }));
    const { data } = await callList(listRefs, ARGS);
    expect(namesOf(data)).toEqual(checkpoints(25).map(({ name }) => name));
    expect(data.totalCount).toBe(60);
    expect(data.next_cursor).toMatch(/^[\w-]+$/);
    expect(data).not.toHaveProperty('notice');
  });

  it('walks 965 branches to their end from one request, each once', async () => {
    hub.answer(PATH, json({ branches: checkpoints(965) }));
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const { data } = await callList(listRefs, { ...ARGS, limit: 300, cursor });
      pages.push(namesOf(data));
      expect(data.totalCount).toBe(965);
      cursor = data.next_cursor;
    } while (cursor !== undefined);
    expect(pages.map((page) => page.length)).toEqual([300, 300, 300, 65]);
    expect(pages.flat()).toEqual(checkpoints(965).map(({ name }) => name));
    expect(hub.requests()).toHaveLength(1);
  });

  it('turns from branches to tags to conversions within the pages', async () => {
    hub.answer(PATH, json(recordedRefs));
    const args = { ...ARGS, limit: 4 };
    const first = await callList(listRefs, args);
    const second = await callList(listRefs, { ...args, cursor: first.data.next_cursor });
    expect([first, second].map(({ data }) => data.refs.map(({ kind }) => kind))).toEqual([
      ['branch', 'branch', 'branch', 'tag'],
      ['tag', 'convert'],
    ]);
    expect(second.data).not.toHaveProperty('next_cursor');
  });

  it('gives no cursor on a full page that ends the list', async () => {
    hub.answer(PATH, json({ branches: checkpoints(25) }));
    const { data } = await callList(listRefs, ARGS);
    expect(data.refs).toHaveLength(25);
    expect(data).not.toHaveProperty('next_cursor');
  });

  it.each([
    ['by default', listRefs],
    ['in strict mode', strict.listRefs],
  ])('gives the whole list at once when limit allows it, %s', async (_mode, tool) => {
    hub.answer(PATH, json({ branches: checkpoints(1_500) }));
    const { content, data } = await callList(tool, { ...ARGS, limit: 100_000 });
    expect(data.refs).toHaveLength(1_500);
    expect(content.rows).toHaveLength(1_500);
    expect(data).not.toHaveProperty('next_cursor');
    expect(data).not.toHaveProperty('notice');
  });

  it('pages what name_contains leaves', async () => {
    hub.answer(PATH, json({ branches: checkpoints(60) }));
    const args = { ...ARGS, name_contains: 'step-1', limit: 6 };
    const first = await callList(listRefs, args);
    const second = await callList(listRefs, { ...args, cursor: first.data.next_cursor });
    expect([namesOf(first.data), namesOf(second.data)]).toEqual([
      ['step-1', 'step-10', 'step-11', 'step-12', 'step-13', 'step-14'],
      ['step-15', 'step-16', 'step-17', 'step-18', 'step-19'],
    ]);
    expect(second.data.totalCount).toBe(11);
    expect(second.data).not.toHaveProperty('next_cursor');
  });

  it('says that a page past the end of a list that has shrunk is empty', async () => {
    const noon = Date.parse('2026-12-22T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'], now: noon });
    hub.answer(PATH, json({ branches: checkpoints(30) }), json({ branches: checkpoints(20) }));
    const first = await callList(listRefs, ARGS);
    vi.setSystemTime(noon + 60_000);
    const { data } = await callList(listRefs, { ...ARGS, cursor: first.data.next_cursor });
    expect(data).toEqual({
      ...ARGS,
      refs: [],
      totalCount: 20,
      notice: 'This page is empty: the previous page was the last.',
    });
  });
});

describe('cursor', () => {
  const FILTERED = { ...ARGS, name_contains: 'step' };

  async function firstPage() {
    hub.answer(PATH, json({ branches: checkpoints(60) }));
    const { data } = await callList(listRefs, FILTERED);
    return data.next_cursor;
  }

  it('may change its limit, and the spelling of an argument', async () => {
    const cursor = await firstPage();
    const { data } = await callList(listRefs, {
      repo_type: 'Datasets',
      repo_id: 'https://huggingface.co/datasets/example-org/example-data',
      name_contains: ' step ',
      limit: 2,
      cursor,
    });
    expect(namesOf(data)).toEqual(['step-25', 'step-26']);
    expect(data.next_cursor).toBeDefined();
  });

  it('is good for the same call with pasted dashes and quotes', async () => {
    const cursor = await firstPage();
    const { data } = await callList(listRefs, {
      repo_type: 'dataset',
      repo_id: '\u201cexample\u2011org/example\u2011data\u201d',
      name_contains: '\u201cstep\u201d',
      limit: 1,
      cursor,
    });
    expect(namesOf(data)).toEqual(['step-25']);
  });

  it.each([
    [{ repo_type: 'model' }],
    [{ repo_id: 'example-org/other-data' }],
    [{ name_contains: 'step-1' }],
    [{ name_contains: '' }],
  ])('is refused, without a request, once %j changes', async (change) => {
    const cursor = await firstPage();
    expectFailure(
      await failTool(listRefs, { ...FILTERED, ...change, cursor }),
      refused('invalid_cursor'),
    );
    expect(hub.requests()).toHaveLength(1);
  });

  it.each([
    ['is not one this tool gave', 'garbage'],
    [
      'comes from another call',
      Buffer.from('{"v":1,"q":"0123456789abcdef","o":25}').toString('base64url'),
    ],
  ])('is refused, without a request, when it %s', async (_case, cursor) => {
    expectFailure(await failTool(listRefs, { ...ARGS, cursor }), refused('invalid_cursor'));
    expect(hub.requests()).toEqual([]);
  });

  it('is unset when it is blank', async () => {
    hub.answer(PATH, json(recordedRefs));
    const { data } = await callList(listRefs, { ...ARGS, cursor: '' });
    expect(data.refs).toHaveLength(6);
  });
});

describe('failures', () => {
  it.each([
    [{ repo_id: 'a/b' }, 'repo_type'],
    [{ repo_type: 'dataset' }, 'repo_id'],
    [{ repo_type: 'collection', repo_id: 'a/b' }, 'repo_type'],
    [{ ...ARGS, limit: 0 }, 'limit'],
    [{ ...ARGS, name_contains: 'x'.repeat(201) }, 'name_contains'],
    [{ ...ARGS, cursor: 'x'.repeat(6_001) }, 'cursor'],
    [{ ...ARGS, include_pull_requests: true }, 'include_pull_requests'],
  ])('refuses arguments outside the schema without a request: %j', async (args, field) => {
    const failure = await failTool(listRefs, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(field);
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    [''],
    ['example-org/'],
    ['example-org/example-data/refs'],
    ['models/example-org/example-data'],
    ['https://huggingface.co/example-org/example-data'],
    ['hf.co/example-org/example-data'],
    ['https://example.com/datasets/example-org/example-data'],
    [HOSTILE_LINE],
  ])('gives invalid_repo_id for the dataset %j, without a request', async (repo_id) => {
    expectFailure(
      await failTool(listRefs, { repo_type: 'dataset', repo_id }),
      refused('invalid_repo_id'),
    );
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    [
      'repo_not_found',
      JsonRpcErrorCode.NotFound,
      () => new Response(errors.repoNotFound.body, errors.repoNotFound),
    ],
    [
      'repo_gated',
      JsonRpcErrorCode.Forbidden,
      () => new Response(errors.gatedRefs.body, errors.gatedRefs),
    ],
    [
      'repo_disabled',
      JsonRpcErrorCode.Forbidden,
      () =>
        new Response('', {
          status: 403,
          headers: { 'x-error-message': 'Access to this resource is disabled.' },
        }),
    ],
  ] as const)('gives %s when the Hub says so', async (reason, code, answer) => {
    hub.answer(PATH, answer());
    const failure = await failTool(listRefs, ARGS);
    expectFailure(failure, { code, reason, recovery: RECOVERY[reason] });
    expect(failure.message).toContain('example-org/example-data');
    expect(failure.data).not.toHaveProperty('retryable', true);
  });

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(PATH, quotaSpent(118));
    const failure = await failTool(listRefs, ARGS);
    expectFailure(failure, {
      code: JsonRpcErrorCode.RateLimited,
      reason: 'rate_limited',
      recovery: RECOVERY.rate_limited,
    });
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });
});
