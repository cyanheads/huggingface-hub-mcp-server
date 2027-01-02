/**
 * @fileoverview Tests for hfhub_search_spaces, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/search-spaces.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import spacesPage from '../fixtures/huggingface-hub/search-spaces.json' with { type: 'json' };
import {
  type Answer,
  advertisedInput,
  callList,
  callTool,
  expectFailure,
  failTool,
  filtersOf,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  movedTo,
  quotaSpent,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const PATH = '/api/spaces';
const HUB_TOKEN = 'eyIkb3IiOlt7Imxpa2VzIjoxNDk2LCJfaWQiOnsiJGd0Ijoi+/fX1dfQ==';

const hub = useHub();
const importTool = () => import('@/mcp-server/tools/definitions/search-spaces.tool.js');
const { searchSpaces } = await hub.load(importTool);
const strict = await hub.load(importTool, { clampLimits: false });

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_author:
    'Pass the namespace before the slash as author, or the whole repository ID as query.',
  invalid_query:
    'Pass a word from the repository ID as query, or omit query to search with the other filters alone, then call hfhub_search_spaces again.',
  invalid_repo_id:
    'Pass uses_model as hfhub_search_models returns repo_id, and uses_dataset as hfhub_search_datasets returns it.',
  invalid_cursor:
    'Repeat hfhub_search_spaces with the same arguments that returned this cursor, or omit cursor to start from the first page.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_search_spaces again with the same arguments.',
} as const;

const refused = (reason: keyof typeof RECOVERY) => ({
  code: JsonRpcErrorCode.ValidationError,
  reason,
  recovery: RECOVERY[reason],
});

/** The label of each output field but the ID, which is the row's heading. */
const LABELS = {
  title: 'Title',
  short_description: 'Description',
  sdk: 'Configured SDK',
  runtime_stage: 'State',
  licenses: 'License',
  models: 'Models',
  models_count: 'Models in all',
  models_declared_count: 'Models on the card',
  models_may_be_cut: 'Model list may be cut',
  datasets: 'Datasets',
  datasets_count: 'Datasets in all',
  datasets_declared_count: 'Datasets on the card',
  datasets_may_be_cut: 'Dataset list may be cut',
  likes: 'Likes',
  trending_score: 'Trending score',
  created_at: 'Created',
  last_modified: 'Modified',
};

const shown = ({ repo_id, ...fields }: { repo_id: string }) => ({
  title: repo_id,
  fields: shownAs(fields, LABELS),
  prose: [],
});

const ids = (count: number, name = 'model') =>
  Array.from({ length: count }, (_, index) => `example-org/${name}-${index}`);

/** Runs a search that matches one Space, and gives back what it sent. */
async function searchFor(args: Record<string, unknown>) {
  hub.answer(PATH, json([{ id: 'a/b' }]));
  const { data } = await callList(searchSpaces, args);
  const url = hub.requests().at(-1);
  return { data, sent: filtersOf(url), url };
}

/**
 * Runs a search that matches nothing.
 *
 * @param lookups - The answers to what it then asks about its names, by path.
 */
async function matchNothing(args: Record<string, unknown>, lookups: Record<string, Answer> = {}) {
  hub.answer(PATH, json([]));
  for (const [path, answer] of Object.entries(lookups)) hub.answer(path, answer);
  return (await callList(searchSpaces, args)).data;
}

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(searchSpaces).toMatchObject({
      name: 'hfhub_search_spaces',
      title: 'Search Hub Spaces',
      description:
        'Search public Spaces, the demo apps hosted on the Hugging Face Hub, by SDK tag, author, tag, or the model or dataset they use. Filters combine with AND. The query matches words in repository IDs, not titles or descriptions. Each row gives the title, short description, configured SDK, running state, declared license, linked models and datasets, and likes. A row shows the first 10 linked models and the first 10 linked datasets; for the rest, call hfhub_get_repo with full_lists. Spaces have no download counts, and the Hub cannot filter them by license. The Hub reports no match total; next_cursor can lead to an empty page. Open one Space with hfhub_get_repo.',
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(searchSpaces.errors?.map((entry) => [entry.reason, entry.recovery]) ?? []),
    ).toEqual(RECOVERY);
  });

  it('points runtime_stage to hfhub_get_repo for runtime_error', () => {
    const description = searchSpaces.output.shape.spaces.element.shape.runtime_stage.description;
    expect(description).toContain('hfhub_get_repo');
    expect(description).toContain('runtime_error');
  });

  it('advertises every input as optional, with no maximum on a number', () => {
    const { properties, ...root } = advertisedInput(searchSpaces);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      additionalProperties: false,
    });
    const text = { type: 'string' };
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      query: described({ ...text, maxLength: 200 }),
      author: described({ ...text, maxLength: 96 }),
      sdk: described({ ...text, enum: ['gradio', 'docker', 'static', 'streamlit'] }),
      uses_model: described({ ...text, maxLength: 300 }),
      uses_dataset: described({ ...text, maxLength: 300 }),
      tags: described({ type: 'array', items: { ...text, maxLength: 300 }, maxItems: 10 }),
      sort: described({
        ...text,
        enum: ['likes', 'trending', 'created', 'modified'],
        default: 'likes',
      }),
      limit: described({ type: 'integer', minimum: 1, default: 25 }),
      cursor: described({ ...text, maxLength: 6_000 }),
    });
  });
});

describe('request', () => {
  it('asks for the 25 most liked Spaces and every field a row shows', async () => {
    const { data, url } = await searchFor({});
    expect([...(url?.searchParams ?? [])].map((param) => param.join('=')).sort()).toEqual([
      'expand[]=cardData',
      'expand[]=createdAt',
      'expand[]=datasets',
      'expand[]=lastModified',
      'expand[]=likes',
      'expand[]=models',
      'expand[]=private',
      'expand[]=runtime',
      'expand[]=sdk',
      'expand[]=tags',
      'expand[]=trendingScore',
      'limit=25',
      'sort=likes',
    ]);
    expect(data).toMatchObject({ appliedSort: 'likes', appliedFilters: [] });
  });

  const EACH_FILTER: [Record<string, unknown>, string[], string[]][] = [
    [{ query: 'site builder' }, ['search=site builder'], ['query=site builder']],
    [{ author: 'openai' }, ['author=openai'], ['author=openai']],
    [{ sdk: 'gradio' }, ['filter=gradio'], ['sdk=gradio']],
    [
      { uses_model: 'openai/whisper-large-v3' },
      ['models=openai/whisper-large-v3'],
      ['uses_model=openai/whisper-large-v3'],
    ],
    [
      { uses_dataset: 'rajpurkar/squad' },
      ['datasets=rajpurkar/squad'],
      ['uses_dataset=rajpurkar/squad'],
    ],
    [
      { tags: ['mcp-server', 'region:us'] },
      ['filter=mcp-server', 'filter=region:us'],
      ['tags=mcp-server', 'tags=region:us'],
    ],
  ];

  it.each(EACH_FILTER)('sends %j alone', async (args, sent, appliedFilters) => {
    const search = await searchFor(args);
    expect(search.sent).toEqual(sent);
    expect(search.data.appliedFilters).toEqual(appliedFilters);
  });

  it('sends every filter at once', async () => {
    const { data, sent } = await searchFor({
      query: 'demo',
      author: 'example-org',
      sdk: 'Docker',
      uses_model: 'https://huggingface.co/openai/whisper-large-v3',
      uses_dataset: 'datasets/rajpurkar/squad',
      tags: 'mcp-server',
    });
    expect(sent).toEqual([
      'author=example-org',
      'datasets=rajpurkar/squad',
      'filter=docker',
      'filter=mcp-server',
      'models=openai/whisper-large-v3',
      'search=demo',
    ]);
    expect(data.appliedFilters).toEqual([
      'query=demo',
      'author=example-org',
      'sdk=docker',
      'uses_model=openai/whisper-large-v3',
      'uses_dataset=rajpurkar/squad',
      'tags=mcp-server',
    ]);
  });

  it.each([
    ['likes', 'likes'],
    ['trending', 'trendingScore'],
    ['created', 'createdAt'],
    ['modified', 'lastModified'],
  ])('sorts by %s as the Hub calls it', async (sort, key) => {
    const { data, url } = await searchFor({ sort });
    expect(url?.searchParams.getAll('sort')).toEqual([key]);
    expect(data.appliedSort).toBe(sort);
  });

  it('reads blank inputs as unset', async () => {
    const { data, sent, url } = await searchFor({
      query: '',
      author: ' ',
      sdk: '',
      uses_model: '',
      uses_dataset: '\t',
      tags: '',
      sort: '',
      limit: '',
      cursor: '',
    });
    expect(sent).toEqual([]);
    expect(url?.searchParams.get('sort')).toBe('likes');
    expect(url?.searchParams.get('limit')).toBe('25');
    expect(data.appliedFilters).toEqual([]);
  });

  it.each([
    [{ sdk: ' GRADIO ' }, 'filter=gradio'],
    [{ sdk: 'Stream-Lit' }, 'filter=streamlit'],
  ])('folds the spelling of an enum: %j', async (args, param) => {
    expect((await searchFor(args)).sent).toEqual([param]);
  });

  it('reads pasted dashes and quotes as plain ones', async () => {
    const { data, sent } = await searchFor({
      query: '\u201csite\u2011builder\u201d',
      author: '"example\u2011org"',
      uses_model: 'openai/whisper\u2011large-v3',
      uses_dataset: '\u201crajpurkar/squad\u201d',
    });
    expect(sent).toEqual([
      'author=example-org',
      'datasets=rajpurkar/squad',
      'models=openai/whisper-large-v3',
      'search=site-builder',
    ]);
    expect(data.appliedFilters).toEqual([
      'query=site-builder',
      'author=example-org',
      'uses_model=openai/whisper-large-v3',
      'uses_dataset=rajpurkar/squad',
    ]);
  });

  it('never asks for a tag list', async () => {
    await searchFor({ sdk: 'gradio', tags: ['mcp-server'] });
    expect(hub.tagListRequests()).toEqual([]);
  });

  it.each([
    [{ query: 'x'.repeat(201) }],
    [{ author: 'x'.repeat(97) }],
    [{ uses_model: 'x'.repeat(301) }],
    [{ uses_dataset: 'x'.repeat(301) }],
    [{ tags: ['mcp-server', 'x'.repeat(301)] }],
    [{ cursor: 'x'.repeat(6_001) }],
    [{ sdk: 'react' }],
    [{ sort: 'downloads' }],
    [{ limit: 0 }],
    [{ tags: Array.from({ length: 11 }, (_, index) => `tag-${index}`) }],
    [{ license: 'mit' }],
  ])('refuses arguments outside the schema without a request: %j', async (args) => {
    const failure = await failTool(searchSpaces, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(Object.keys(args)[0]);
    expect(hub.requests()).toEqual([]);
  });
});

describe('rows', () => {
  it('gives each field the Hub has, on both surfaces', async () => {
    hub.answer(PATH, json(spacesPage.slice(0, 1)));
    const { content, data } = await callList(searchSpaces);
    expect(data.spaces).toStrictEqual([
      {
        repo_id: 'example-user/site-builder',
        title: 'Site Builder v4',
        short_description: 'Generate any application by describing it',
        sdk: 'docker',
        runtime_stage: 'RUNNING',
        licenses: ['mit'],
        models: ['deepseek-ai/DeepSeek-V3.2', 'Qwen/Qwen3-Coder-30B-A3B-Instruct'],
        datasets: [],
        likes: 16_550,
        trending_score: 0,
        created_at: '2025-03-26T19:26:05.000Z',
        last_modified: '2026-02-06T12:47:43.000Z',
      },
    ]);
    expect(content.opening).toEqual({ 'Spaces on this page': '1' });
    expect(content.rows).toEqual([
      {
        title: 'example-user/site-builder',
        prose: [],
        fields: {
          Title: 'Site Builder v4',
          Description: 'Generate any application by describing it',
          'Configured SDK': 'docker',
          State: 'RUNNING',
          License: 'mit',
          Models: 'deepseek-ai/DeepSeek-V3.2, Qwen/Qwen3-Coder-30B-A3B-Instruct',
          Datasets: 'none',
          Likes: '16550',
          'Trending score': '0',
          Created: '2025-03-26T19:26:05.000Z',
          Modified: '2026-02-06T12:47:43.000Z',
        },
      },
    ]);
  });

  it('writes a heading and lines of labeled values for each Space', async () => {
    hub.answer(PATH, json(spacesPage.slice(2)));
    const { blocks } = await callTool(searchSpaces);
    expect(blocks[0]?.split('\n').slice(0, 6)).toEqual([
      '**Spaces on this page:** 1',
      '',
      '### example-lab/computer-agent',
      '**Title:** Computer Agent',
      '**Configured SDK:** gradio | **State:** PAUSED | **License:** not declared',
      '**Models:** Qwen/Qwen2.5-VL-72B-Instruct | **Datasets:** example-user/screenshots, example-lab/computer-agent-logs',
    ]);
  });

  it('shows the same values on both surfaces for rows of every shape', async () => {
    hub.answer(PATH, json(spacesPage));
    const { content, data } = await callList(searchSpaces);
    expect(data.spaces).toHaveLength(3);
    expect(content.rows).toEqual(data.spaces.map(shown));
  });

  it('shows 10 linked models and 10 linked datasets whole, with no count', async () => {
    const [models, datasets] = [ids(10), ids(10, 'data')];
    hub.answer(PATH, json([{ id: 'a/b', models, datasets, cardData: { models, datasets } }]));
    const { content, data } = await callList(searchSpaces);
    expect(data.spaces).toStrictEqual([{ repo_id: 'a/b', licenses: [], models, datasets }]);
    expect(content.rows[0]?.fields).toEqual({
      License: 'not declared',
      Models: models.join(', '),
      Datasets: datasets.join(', '),
    });
  });

  it('shows the first 10 linked models and datasets of each Space, and what is known of the rest', async () => {
    hub.answer(
      PATH,
      json([
        { id: 'a/counted', models: ids(11), datasets: ids(199, 'data') },
        {
          id: 'a/declared',
          models: ids(200),
          datasets: ids(3, 'data'),
          cardData: { models: [...ids(359), ...ids(4)], datasets: ids(3, 'data') },
        },
        { id: 'a/undeclared', datasets: ids(200, 'data') },
      ]),
    );
    const { content, data } = await callList(searchSpaces);
    expect(data.spaces).toStrictEqual([
      {
        repo_id: 'a/counted',
        licenses: [],
        models: ids(10),
        models_count: 11,
        datasets: ids(10, 'data'),
        datasets_count: 199,
      },
      {
        repo_id: 'a/declared',
        licenses: [],
        models: ids(10),
        models_count: 200,
        models_may_be_cut: true,
        models_declared_count: 359,
        datasets: ids(3, 'data'),
      },
      {
        repo_id: 'a/undeclared',
        licenses: [],
        models: [],
        datasets: ids(10, 'data'),
        datasets_count: 200,
        datasets_may_be_cut: true,
      },
    ]);
    expect(content.rows.map(({ fields }) => fields)).toEqual([
      {
        License: 'not declared',
        Models: ids(10).join(', '),
        'Models in all': '11',
        Datasets: ids(10, 'data').join(', '),
        'Datasets in all': '199',
      },
      {
        License: 'not declared',
        Models: ids(10).join(', '),
        'Models in all': 'at least 200',
        'Models on the card': '359',
        'Model list may be cut': 'true',
        Datasets: ids(3, 'data').join(', '),
      },
      {
        License: 'not declared',
        Models: 'none',
        Datasets: ids(10, 'data').join(', '),
        'Datasets in all': 'at least 200',
        'Dataset list may be cut': 'true',
      },
    ]);
  });

  it('shows the same part of a list when a page comes from the cache', async () => {
    hub.answer(PATH, json([{ id: 'a/b', models: ids(200) }]));
    const [first, second] = [await callList(searchSpaces), await callList(searchSpaces)];
    expect(first.data.spaces[0]).toMatchObject({ models: ids(10), models_count: 200 });
    expect(second.data).toEqual(first.data);
    expect(hub.requests()).toHaveLength(1);
  });

  it('leaves out what the Hub leaves out, and reports a missing list as empty', async () => {
    hub.answer(PATH, json([{ id: 'example-org/bare' }]));
    const { content, data } = await callList(searchSpaces);
    expect(data.spaces).toStrictEqual([
      { repo_id: 'example-org/bare', licenses: [], models: [], datasets: [] },
    ]);
    expect(content.rows).toEqual([
      {
        title: 'example-org/bare',
        prose: [],
        fields: { License: 'not declared', Models: 'none', Datasets: 'none' },
      },
    ]);
  });

  it('keeps only runtime_stage and tolerates errorMessage and volumes on search rows', async () => {
    hub.answer(
      PATH,
      json([
        {
          id: 'example-org/failing-space',
          runtime: {
            stage: 'CONFIG_ERROR',
            errorMessage: 'torch version incompatible',
            volumes: [
              {
                type: 'bucket',
                source: 'example-org/storage',
                mountPath: '/data',
                readOnly: false,
                configuredByUserId: '624bebf604abc7ebb01789af',
              },
            ],
          },
        },
        {
          id: 'example-org/malformed-runtime',
          runtime: {
            stage: 'PAUSED',
            errorMessage: 123,
            volumes: 'not-an-array',
          },
        },
        {
          id: 'example-org/malformed-volume-entry',
          runtime: {
            stage: 'RUNNING',
            errorMessage: null,
            volumes: [null, { type: '', mountPath: '/x' }],
          },
        },
      ]),
    );
    const { content, data } = await callList(searchSpaces);
    expect(data.spaces).toStrictEqual([
      {
        repo_id: 'example-org/failing-space',
        runtime_stage: 'CONFIG_ERROR',
        licenses: [],
        models: [],
        datasets: [],
      },
      {
        repo_id: 'example-org/malformed-runtime',
        runtime_stage: 'PAUSED',
        licenses: [],
        models: [],
        datasets: [],
      },
      {
        repo_id: 'example-org/malformed-volume-entry',
        runtime_stage: 'RUNNING',
        licenses: [],
        models: [],
        datasets: [],
      },
    ]);
    expect(content.rows).toEqual(data.spaces.map(shown));
    expect(JSON.stringify(data)).not.toContain('configuredByUserId');
    expect(JSON.stringify(content)).not.toContain('torch version incompatible');
    expect(JSON.stringify(content)).not.toContain('configuredByUserId');
  });

  it('carries text that looks like Markdown unchanged in every field', async () => {
    hub.answer(
      PATH,
      json([
        {
          id: HOSTILE_LINE,
          sdk: HOSTILE_TEXT,
          runtime: { stage: HOSTILE_TEXT },
          models: [HOSTILE_TEXT, ...ids(199)],
          datasets: [HOSTILE_LINE, HOSTILE_TEXT, ...ids(198)],
          cardData: {
            models: [HOSTILE_TEXT, ...ids(200)],
            datasets: [HOSTILE_LINE, HOSTILE_TEXT, ...ids(199)],
            title: HOSTILE_TEXT,
            short_description: HOSTILE_TEXT,
            license: [HOSTILE_TEXT, 'mit'],
          },
          likes: 0,
          trendingScore: 0.5,
          createdAt: HOSTILE_TEXT,
          lastModified: HOSTILE_TEXT,
        },
        spacesPage[0],
      ]),
    );
    const { content, data } = await callList(searchSpaces);
    const [hostile] = data.spaces;
    expect(Object.keys(hostile ?? {}).sort()).toEqual(
      Object.keys(searchSpaces.output.shape.spaces.element.shape).sort(),
    );
    expect(hostile).toMatchObject({
      repo_id: HOSTILE_LINE,
      title: HOSTILE_TEXT,
      licenses: [HOSTILE_TEXT, 'mit'],
      models: [HOSTILE_TEXT, ...ids(9)],
      datasets: [HOSTILE_LINE, HOSTILE_TEXT, ...ids(8)],
    });
    expect(content.rows).toEqual(data.spaces.map(shown));
  });
});

describe('pages', () => {
  it('gives a cursor on a full page that more rows follow', async () => {
    hub.answer(PATH, json(spacesPage, { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchSpaces, { limit: 3 });
    expect(data.spaces).toHaveLength(3);
    expect(data.next_cursor).toMatch(/^[\w-]+$/);
    expect(data).not.toHaveProperty('notice');
  });

  it('gives none on a page shorter than its limit', async () => {
    hub.answer(PATH, json(spacesPage));
    const { data } = await callList(searchSpaces, { limit: 4 });
    expect(data).not.toHaveProperty('next_cursor');
    expect(data).not.toHaveProperty('notice');
  });

  it('says that nothing matched on an empty first page', async () => {
    hub.answer(PATH, json([]));
    const { content, data } = await callList(searchSpaces);
    expect(data).toEqual({
      spaces: [],
      appliedSort: 'likes',
      appliedFilters: [],
      notice: 'No Spaces matched.',
    });
    expect(content.opening).toEqual({ 'Spaces on this page': '0' });
  });

  it('says that an empty later page follows the last one', async () => {
    hub.answer(PATH, json(spacesPage, { nextCursor: HUB_TOKEN }), json([]));
    const args = { sdk: 'gradio', author: 'example-org' };
    const first = await callList(searchSpaces, args);
    const { data } = await callList(searchSpaces, { ...args, cursor: first.data.next_cursor });
    expect(data).toEqual({
      spaces: [],
      appliedSort: 'likes',
      appliedFilters: ['author=example-org', 'sdk=gradio'],
      notice: 'This page is empty: the previous page was the last.',
    });
  });

  it('says nothing about a page without rows that still has a next page', async () => {
    hub.answer(PATH, json([], { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchSpaces, { query: 'demo' });
    expect(data.next_cursor).toBeDefined();
    expect(data).not.toHaveProperty('notice');
  });
});

describe('cursor', () => {
  const ARGS = { query: 'demo', sdk: 'gradio' };

  async function firstPage() {
    hub.answer(PATH, json(spacesPage, { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchSpaces, ARGS);
    return data.next_cursor;
  }

  it('repeats the request with the Hub token added', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json(spacesPage.slice(0, 1)));
    const { data } = await callList(searchSpaces, { ...ARGS, cursor });
    const [first, second] = hub.requests();
    expect(second?.searchParams.get('cursor')).toBe(HUB_TOKEN);
    second?.searchParams.delete('cursor');
    expect([...(second?.searchParams ?? [])]).toEqual([...(first?.searchParams ?? [])]);
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('may change its limit, and the spelling of a filter', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json([]));
    await callList(searchSpaces, { query: ' demo', sdk: 'Gradio', limit: 500, cursor });
    expect(hub.requests()[1]?.searchParams.get('limit')).toBe('500');
    expect(hub.requests()[1]?.searchParams.get('cursor')).toBe(HUB_TOKEN);
  });

  it.each([
    [{ query: 'agent' }],
    [{ author: 'openai' }],
    [{ sdk: 'docker' }],
    [{ uses_model: 'a/b' }],
    [{ uses_dataset: 'a/b' }],
    [{ tags: ['mcp-server'] }],
    [{ sort: 'trending' }],
  ])('is refused, without a search, once %j changes', async (change) => {
    const cursor = await firstPage();
    const failure = await failTool(searchSpaces, { ...ARGS, ...change, cursor });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toHaveLength(1);
  });

  it('is refused when it is not one this tool gave', async () => {
    const failure = await failTool(searchSpaces, { cursor: 'garbage' });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toEqual([]);
  });

  it('is refused when the Hub refuses it', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, new Response(errors.invalidSearchCursor.body, errors.invalidSearchCursor));
    const failure = await failTool(searchSpaces, { ...ARGS, cursor });
    expectFailure(failure, refused('invalid_cursor'));
  });
});

describe('limit', () => {
  it('is served at 1,000 when it is higher, and says so', async () => {
    hub.answer(PATH, json(spacesPage));
    const { data } = await callList(searchSpaces, { limit: 1_001 });
    expect(hub.requests()[0]?.searchParams.get('limit')).toBe('1000');
    expect(data.notice).toBe('limit 1001 is above the 1000-row maximum, so 1000 was applied.');
  });

  it('is served as asked up to 1,000', async () => {
    hub.answer(PATH, json(spacesPage));
    const { data } = await callList(searchSpaces, { limit: 1_000 });
    expect(hub.requests()[0]?.searchParams.get('limit')).toBe('1000');
    expect(data).not.toHaveProperty('notice');
  });

  it('is advertised and enforced in strict mode', async () => {
    expect(advertisedInput(strict.searchSpaces).properties.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 1_000,
      default: 25,
    });
    const failure = await failTool(strict.searchSpaces, { limit: 1_001 });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain('limit');
    expect(hub.requests()).toEqual([]);

    hub.answer(PATH, json(spacesPage));
    const { data } = await callList(strict.searchSpaces, { limit: 1_000 });
    expect(data).not.toHaveProperty('notice');
  });
});

describe('notice', () => {
  it('counts SDK differences on each page alongside the other notices', async () => {
    const different = { id: 'a/b', sdk: 'docker' };
    hub.answer(
      PATH,
      json([different, { id: 'a/c', sdk: 'gradio' }, { id: 'a/d' }], { nextCursor: 'second' }),
      json([different, { id: 'a/e', sdk: 'static' }], { nextCursor: 'last' }),
      json([{ id: 'a/f', sdk: 'gradio' }], { nextCursor: 'end' }),
      json([]),
    );
    const args = { sdk: 'GRADIO', uses_model: 'a/b' };
    const first = await callList(searchSpaces, args);
    expect(first.data.notice).toContain('Rows cover one spelling');
    expect(first.data.notice).toContain(
      '1 of 3 Spaces here carries the gradio tag but is built with another SDK. Check sdk on each row.',
    );
    const second = await callList(searchSpaces, { ...args, cursor: first.data.next_cursor });
    expect(second.data.notice).toBe(
      '2 of 2 Spaces here carry the gradio tag but are built with another SDK. Check sdk on each row.',
    );
    const last = await callList(searchSpaces, { ...args, cursor: second.data.next_cursor });
    expect(last.data.notice).toBeUndefined();
    const end = await callList(searchSpaces, { ...args, cursor: last.data.next_cursor });
    expect(end.data.notice).toBe('This page is empty: the previous page was the last.');
  });

  it.each(['a b', 'hexgrad/Kokoro-TTS', 'a/b', 'two words', '..', '.', 'a--b', '@qwen', '%2e%2e'])(
    'refuses malformed author %j before any request',
    async (author) => {
      expectFailure(
        await failTool(searchSpaces, { author, uses_model: 'a/b' }),
        refused('invalid_author'),
      );
      expect(hub.requests()).toEqual([]);
      expect(hub.tagListRequests()).toEqual([]);
    },
  );

  it('binds the cursor to the normalized profile and query', async () => {
    hub.answer(PATH, json([{ id: 'a/b' }], { nextCursor: HUB_TOKEN }), json([]));
    const first = await callList(searchSpaces, {
      author: '“https://hf.co/A–b/?q=1#x”',
      query: '“fíne–web”',
    });
    expect(first.data.appliedFilters).toEqual(['query=fine-web', 'author=A-b']);
    expect(filtersOf(hub.requests()[0])).toEqual(['author=A-b', 'search=fine-web']);
    const second = await callList(searchSpaces, {
      author: 'A-b/',
      query: 'fi\u0301ne-web',
      cursor: first.data.next_cursor,
    });
    expect(second.data.notice).toBe('This page is empty: the previous page was the last.');
  });

  it('keeps the configured SDK without comment for a literal tag', async () => {
    hub.answer(PATH, json([{ id: 'a/b', sdk: 'docker' }]));
    const { data, content } = await callList(searchSpaces, { tags: ['gradio'] });
    expect(data.notice).toBeUndefined();
    expect(data.spaces[0]?.sdk).toBe('docker');
    expect(content.rows[0]?.fields['Configured SDK']).toBe('docker');
  });

  it.each([
    [
      { query: 'a chat demo' },
      'No Spaces matched. query matches words in repository IDs, not card text; try fewer words.',
    ],
    [
      { sdk: 'static', tags: ['mcp-server'] },
      'No Spaces matched. tags must match exactly, including case. Filters combine with AND; drop one and search again.',
    ],
    [{ sdk: 'static' }, 'No Spaces matched.'],
  ])('explains why %j matched nothing', async (args, notice) => {
    expect((await matchNothing(args)).notice).toBe(notice);
  });

  it('keeps the limit and query hints when an account could not be checked', async () => {
    const data = await matchNothing(
      { query: 'q', author: 'a', limit: 3_000 },
      {
        '/api/organizations/a/overview': new Response('', { status: 403 }),
      },
    );
    expect(data.notice).toBe(
      'limit 3000 is above the 1000-row maximum, so 1000 was applied. No Spaces matched. author must match the namespace exactly, including case. query matches words in repository IDs, not card text; try fewer words. Filters combine with AND; drop one and search again.',
    );
  });

  it('says when an author has no public Spaces, and keeps the spelling sentence when numSpaces > 0', async () => {
    const emptyExact = await matchNothing(
      { author: 'CohereForAI' },
      {
        '/api/organizations/CohereForAI/overview': json({
          name: 'CohereForAI',
          numModels: 0,
          numDatasets: 0,
          numSpaces: 0,
        }),
      },
    );
    expect(emptyExact.notice).toBe(
      'No Spaces matched. The Hub has an account named CohereForAI, and it has no public Spaces. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.',
    );

    const emptyOther = await matchNothing({ author: 'cohereforai' });
    expect(emptyOther.notice).toBe(
      "No Spaces matched. The Hub's current name for this account is CohereForAI, and it has no public Spaces. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.",
    );

    const nonZero = await matchNothing(
      { author: 'THUDM' },
      {
        '/api/organizations/THUDM/overview': json({
          name: 'THUDM',
          numModels: 0,
          numDatasets: 0,
          numSpaces: 1,
        }),
      },
    );
    expect(nonZero.notice).toBe(
      'No Spaces matched. author is spelled correctly: the Hub has an account named THUDM.',
    );
  });

  it('names the current ID of the model it was asked for, and keeps the filter as it was sent', async () => {
    const data = await matchNothing(
      { uses_model: 'qwen/qwen2.5-7b-instruct' },
      {
        '/api/models/qwen/qwen2.5-7b-instruct': movedTo('/api/models/Qwen/Qwen2.5-7B-Instruct'),
        '/api/models/Qwen/Qwen2.5-7B-Instruct': json({ id: 'Qwen/Qwen2.5-7B-Instruct' }),
      },
    );
    expect(data.notice).toBe(
      "No Spaces matched. The Hub's current ID for this model is Qwen/Qwen2.5-7B-Instruct; search again with uses_model set to it. The Hub searches only the first 200 linked models of a Space, so one that links more can be missing.",
    );
    expect(data.appliedFilters).toEqual(['uses_model=qwen/qwen2.5-7b-instruct']);
  });

  it('says what the Hub has for each name when several are given', async () => {
    const data = await matchNothing(
      { author: 'qwen/', uses_model: 'a/b', uses_dataset: 'datasets/example-org/data' },
      {
        '/api/organizations/qwen/overview': json({ name: 'Qwen' }),
        '/api/models/a/b': json({ id: 'a/b' }),
        '/api/datasets/example-org/data': new Response(
          errors.repoNotFound.body,
          errors.repoNotFound,
        ),
      },
    );
    expect(data.notice).toBe(
      [
        'No Spaces matched.',
        "The Hub's current name for this account is Qwen; search again with author set to it.",
        'The Hub has no public dataset "example-org/data", so check the spelling of uses_dataset, unless the dataset was deleted or made private: links to it still match.',
        'A Space can link a repository by a former ID, so try that spelling too.',
        'The Hub searches only the first 200 linked models and the first 200 linked datasets of a Space, so one that links more can be missing.',
        'Filters combine with AND; drop one and search again.',
      ].join(' '),
    );
  });

  it.each([
    [{ uses_model: 'THUDM/chatglm3-6b' }, 'uses_model', 'linked models'],
    [{ uses_dataset: 'squad' }, 'uses_dataset', 'linked datasets'],
    [
      { uses_model: 'a/b', uses_dataset: 'squad' },
      'uses_model and uses_dataset',
      'linked models and the first 200 linked datasets',
    ],
  ])('says what the rows for %j can miss', async (args, inputs, links) => {
    const { data } = await searchFor(args);
    expect(data.spaces).toHaveLength(1);
    expect(data.notice).toBe(
      `Rows cover one spelling of ${inputs}. A Space can link a repository by its current ID or a former one, so search the other spellings too. The Hub searches only the first 200 ${links} of a Space, so one that links more can be missing.`,
    );
    expect(hub.requests()).toHaveLength(1);
  });

  it('shows caller text exactly among the filters', async () => {
    const { data } = await searchFor({ query: HOSTILE_LINE, tags: [HOSTILE_LINE] });
    expect(data.appliedFilters).toEqual([`query=${HOSTILE_LINE}`, `tags=${HOSTILE_LINE}`]);
  });
});

describe('failures', () => {
  it.each([
    { query: '---' },
    { query: '\u2013' },
    { query: '/', author: 'openai', sdk: 'gradio' },
    { query: '\u0301', sdk: 'docker' },
    { query: '\ud83e\udd17', cursor: 'garbage', uses_model: 'not a repo' },
  ])('gives invalid_query for %j, without a request', async (args) => {
    expectFailure(await failTool(searchSpaces, args), refused('invalid_query'));
    expect(hub.requests()).toEqual([]);
  });

  it.each(['chat -', 'C++'])('searches for %j, which has a letter', async (query) => {
    const { data, sent } = await searchFor({ query });
    expect(sent).toEqual([`search=${query}`]);
    expect(data.appliedFilters).toEqual([`query=${query}`]);
  });

  it.each([
    { uses_model: 'not a repo' },
    { uses_model: 'https://huggingface.co/datasets/rajpurkar/squad' },
    { uses_model: 'openai/whisper-large-v3/tree/main' },
    { uses_dataset: 'https://huggingface.co/openai/whisper-large-v3' },
    { uses_dataset: 'a--b/c' },
  ])('gives invalid_repo_id for %j, without a request', async (args) => {
    expectFailure(await failTool(searchSpaces, args), refused('invalid_repo_id'));
    expect(hub.requests()).toEqual([]);
  });

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(PATH, quotaSpent(118));
    const failure = await failTool(searchSpaces);
    expectFailure(failure, {
      code: JsonRpcErrorCode.RateLimited,
      reason: 'rate_limited',
      recovery: RECOVERY.rate_limited,
    });
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });

  it("gives rate_limited once this server's own share of the quota is spent", async () => {
    // 60 requests in 30 seconds is the share of a server without a token.
    hub.answer(PATH, ...Array.from({ length: 60 }, () => json([])));
    for (let index = 0; index < 60; index += 1)
      await callTool(searchSpaces, { query: `q${index}` });

    const failure = await failTool(searchSpaces, { query: 'one more' });
    expectFailure(failure, {
      code: JsonRpcErrorCode.RateLimited,
      reason: 'rate_limited',
      recovery: RECOVERY.rate_limited,
    });
    // A wait of up to 10 seconds would have been waited out.
    expect(failure.data.retryAfter).toBeGreaterThan(10);
    expect(hub.requests()).toHaveLength(60);
  });
});
