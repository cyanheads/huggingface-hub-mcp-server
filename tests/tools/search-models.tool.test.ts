/**
 * @fileoverview Tests for hfhub_search_models, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/search-models.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import modelsPage from '../fixtures/huggingface-hub/search-models.json' with { type: 'json' };
import tagLists from '../fixtures/huggingface-hub/vocabulary-models.json' with { type: 'json' };
import {
  advertisedInput,
  callList,
  callTool,
  expectFailure,
  failTool,
  filtersOf,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  quotaSpent,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const PATH = '/api/models';
const HUB_TOKEN = 'eyIkb3IiOlt7ImRvd25sb2FkcyI6MTQ5NjMxNywiX2lkIjp7+/fX1dfQ==';

const hub = useHub();
const importTool = () => import('@/mcp-server/tools/definitions/search-models.tool.js');
const { searchModels } = await hub.load(importTool);
const strict = await hub.load(importTool, { clampLimits: false });

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_repo_id:
    'Pass base_model as hfhub_search_models returns repo_id, and trained_on_dataset as hfhub_search_datasets returns it.',
  invalid_arxiv_id:
    'Pass arxiv_id as four digits, a dot, and four or five digits, such as 2401.12345, then call hfhub_search_models again.',
  missing_base_model:
    "Add base_model with the parent model's ID, or drop base_model_relation, then call hfhub_search_models again.",
  invalid_parameter_range:
    'Set min_parameters at or below max_parameters and call hfhub_search_models again.',
  invalid_cursor:
    'Repeat hfhub_search_models with the same arguments that returned this cursor, or omit cursor to start from the first page.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_search_models again with the same arguments.',
} as const;

const refused = (reason: keyof typeof RECOVERY) => ({
  code: JsonRpcErrorCode.ValidationError,
  reason,
  recovery: RECOVERY[reason],
});

/** The label of each output field but the ID, which is the row's heading. */
const LABELS = {
  task: 'Task',
  library: 'Library',
  licenses: 'License',
  gated: 'Gated',
  parameter_count: 'Parameters',
  base_model_relation: 'Base model relation',
  base_models: 'Base models',
  downloads_30d: 'Downloads (30 days)',
  downloads_all_time: 'Downloads (all time)',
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

/** Runs a search that matches nothing, and gives back what it sent and what it said. */
async function searchFor(args: Record<string, unknown>) {
  hub.answerTagLists('model', tagLists);
  hub.answer(PATH, json([]));
  const { data } = await callList(searchModels, args);
  const url = hub.requests().at(-1);
  return { data, sent: filtersOf(url), url };
}

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(searchModels).toMatchObject({
      name: 'hfhub_search_models',
      title: 'Search Hub models',
      description:
        "Search public models on the Hugging Face Hub by task, library, language, license, author, base model, training dataset, paper, parameter count, or gating, and rank them by downloads, likes, trend, or date. Filters combine with AND. The query matches words in repository IDs, not model card text. Each row gives the model's task, library, declared license, gating, parameter count, base model, downloads, and likes. The Hub reports no match total; next_cursor means more follow. Get exact task, library, license, and language values from hfhub_lookup_vocabulary, and open one model with hfhub_get_repo.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(searchModels.errors?.map((entry) => [entry.reason, entry.recovery]) ?? []),
    ).toEqual(RECOVERY);
  });

  it('advertises every input as optional, with no maximum on a number', () => {
    const { properties, ...root } = advertisedInput(searchModels);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      additionalProperties: false,
    });
    const text = { type: 'string' };
    const count = { type: 'integer', minimum: 0 };
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      query: described({ ...text, maxLength: 200 }),
      author: described({ ...text, maxLength: 96 }),
      task: described({ ...text, maxLength: 200 }),
      library: described({ ...text, maxLength: 200 }),
      language: described({ ...text, maxLength: 200 }),
      license: described({ ...text, maxLength: 200 }),
      base_model: described({ ...text, maxLength: 300 }),
      base_model_relation: described({
        ...text,
        enum: ['adapter', 'drafter', 'finetune', 'merge', 'quantized'],
      }),
      trained_on_dataset: described({ ...text, maxLength: 300 }),
      arxiv_id: described({ ...text, maxLength: 300 }),
      min_parameters: described(count),
      max_parameters: described(count),
      gated: described({ type: 'boolean' }),
      tags: described({ type: 'array', items: { ...text, maxLength: 300 }, maxItems: 10 }),
      sort: described({
        ...text,
        enum: ['downloads', 'likes', 'trending', 'created', 'modified'],
        default: 'downloads',
      }),
      limit: described({ type: 'integer', minimum: 1, default: 25 }),
      cursor: described({ ...text, maxLength: 6_000 }),
    });
  });
});

describe('request', () => {
  it('asks for the 25 most downloaded models and every field a row shows', async () => {
    const { data, url } = await searchFor({});
    expect([...(url?.searchParams ?? [])].map((param) => param.join('=')).sort()).toEqual([
      'expand[]=baseModels',
      'expand[]=createdAt',
      'expand[]=downloads',
      'expand[]=downloadsAllTime',
      'expand[]=gated',
      'expand[]=lastModified',
      'expand[]=library_name',
      'expand[]=likes',
      'expand[]=pipeline_tag',
      'expand[]=private',
      'expand[]=safetensors',
      'expand[]=tags',
      'expand[]=trendingScore',
      'limit=25',
      'sort=downloads',
    ]);
    expect(data).toMatchObject({ appliedSort: 'downloads', appliedFilters: [] });
  });

  const EACH_FILTER: [Record<string, unknown>, string[], string[]][] = [
    [{ query: 'whisper turbo' }, ['search=whisper turbo'], ['query=whisper turbo']],
    [{ author: 'openai' }, ['author=openai'], ['author=openai']],
    [{ task: 'fill-mask' }, ['pipeline_tag=fill-mask'], ['task=fill-mask']],
    [{ library: 'gguf' }, ['filter=gguf'], ['library=gguf']],
    [{ language: 'ja' }, ['filter=ja'], ['language=ja']],
    [{ license: 'mit' }, ['filter=license:mit'], ['license=mit']],
    [
      { base_model: 'openai/whisper-large-v3' },
      ['filter=base_model:openai/whisper-large-v3'],
      ['base_model=openai/whisper-large-v3'],
    ],
    [
      { base_model: 'openai/whisper-large-v3', base_model_relation: 'quantized' },
      ['filter=base_model:quantized:openai/whisper-large-v3'],
      ['base_model=openai/whisper-large-v3', 'base_model_relation=quantized'],
    ],
    [
      { trained_on_dataset: 'rajpurkar/squad' },
      ['filter=dataset:rajpurkar/squad'],
      ['trained_on_dataset=rajpurkar/squad'],
    ],
    [{ arxiv_id: '2212.04356' }, ['filter=arxiv:2212.04356'], ['arxiv_id=2212.04356']],
    [{ min_parameters: 0 }, ['num_parameters=min:0'], ['min_parameters=0']],
    [
      { max_parameters: 7_000_000_000 },
      ['num_parameters=max:7000000000'],
      ['max_parameters=7000000000'],
    ],
    [
      { min_parameters: 1_000, max_parameters: 1_000 },
      ['num_parameters=min:1000,max:1000'],
      ['min_parameters=1000', 'max_parameters=1000'],
    ],
    [{ gated: true }, ['gated=true'], ['gated=true']],
    [{ gated: false }, ['gated=false'], ['gated=false']],
    [
      { tags: ['custom_code', 'region:us'] },
      ['filter=custom_code', 'filter=region:us'],
      ['tags=custom_code', 'tags=region:us'],
    ],
  ];

  it.each(EACH_FILTER)('sends %j alone', async (args, sent, appliedFilters) => {
    const search = await searchFor(args);
    expect(search.sent).toEqual(sent);
    expect(search.data.appliedFilters).toEqual(appliedFilters);
  });

  it('sends every filter at once', async () => {
    const { data, sent } = await searchFor({
      query: 'whisper',
      author: 'openai',
      task: 'Automatic Speech Recognition',
      library: 'Transformers',
      language: 'Japanese',
      license: 'Apache 2.0',
      base_model: 'openai/whisper-large-v3',
      base_model_relation: 'finetune',
      trained_on_dataset: 'example-org/speech',
      arxiv_id: 'arXiv:2212.04356v1',
      min_parameters: 1,
      max_parameters: 2,
      gated: false,
      tags: ['gguf'],
    });
    expect(sent).toEqual([
      'author=openai',
      'filter=arxiv:2212.04356',
      'filter=base_model:finetune:openai/whisper-large-v3',
      'filter=dataset:example-org/speech',
      'filter=gguf',
      'filter=ja',
      'filter=license:apache-2.0',
      'filter=transformers',
      'gated=false',
      'num_parameters=min:1,max:2',
      'pipeline_tag=automatic-speech-recognition',
      'search=whisper',
    ]);
    expect(data.appliedFilters).toEqual([
      'query=whisper',
      'author=openai',
      'task=automatic-speech-recognition',
      'library=transformers',
      'language=ja',
      'license=apache-2.0',
      'base_model=openai/whisper-large-v3',
      'base_model_relation=finetune',
      'trained_on_dataset=example-org/speech',
      'arxiv_id=2212.04356',
      'min_parameters=1',
      'max_parameters=2',
      'gated=false',
      'tags=gguf',
    ]);
  });

  it.each([
    ['downloads', 'downloads'],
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
      task: '',
      library: '',
      language: '',
      license: '\t',
      base_model: '',
      base_model_relation: '',
      trained_on_dataset: '',
      arxiv_id: '',
      min_parameters: '',
      max_parameters: ' ',
      gated: '',
      tags: '',
      sort: '',
      limit: '',
      cursor: '',
    });
    expect(sent).toEqual([]);
    expect(url?.searchParams.get('sort')).toBe('downloads');
    expect(url?.searchParams.get('limit')).toBe('25');
    expect(data.appliedFilters).toEqual([]);
    expect(hub.tagListRequests()).toEqual([]);
  });

  it.each([
    [{ sort: 'Trending' }, 'sort=trendingScore'],
    [{ base_model: 'a/b', base_model_relation: 'Fine-Tune' }, 'filter=base_model:finetune:a/b'],
    [{ base_model: 'a/b', base_model_relation: ' QUANTIZED ' }, 'filter=base_model:quantized:a/b'],
  ])('folds the spelling of an enum: %j', async (args, param) => {
    const { url } = await searchFor(args);
    expect([...(url?.searchParams ?? [])].map((pair) => pair.join('='))).toContain(param);
  });

  it.each([
    ['a lone tag', 'gguf', ['filter=gguf']],
    ['a lone number', 2024, ['filter=2024']],
    ['a stringified list', '["gguf","region:us"]', ['filter=gguf', 'filter=region:us']],
    ['a list with blanks', ['', 'gguf', ' '], ['filter=gguf']],
    ['a tag whose case matters', ['License:MIT'], ['filter=License:MIT']],
  ])('takes %s', async (_case, tags, sent) => {
    expect((await searchFor({ tags })).sent).toEqual(sent);
  });

  it('takes numbers and booleans sent as text', async () => {
    const { sent, url } = await searchFor({ limit: '40', min_parameters: '7', gated: 'true' });
    expect(sent).toEqual(['gated=true', 'num_parameters=min:7']);
    expect(url?.searchParams.get('limit')).toBe('40');
  });

  it.each([
    ['https://huggingface.co/openai/whisper-large-v3', 'openai/whisper-large-v3'],
    ['https://hf.co/openai/whisper-large-v3/', 'openai/whisper-large-v3'],
    ['hf://openai/whisper-large-v3', 'openai/whisper-large-v3'],
    ['models/openai/whisper-large-v3', 'openai/whisper-large-v3'],
    ['gpt2', 'gpt2'],
  ])('reads the base model %s', async (written, id) => {
    const { data, sent } = await searchFor({ base_model: written });
    expect(sent).toEqual([`filter=base_model:${id}`]);
    expect(data.appliedFilters).toEqual([`base_model=${id}`]);
  });

  it.each([
    ['https://huggingface.co/datasets/rajpurkar/squad', 'rajpurkar/squad'],
    ['datasets/rajpurkar/squad', 'rajpurkar/squad'],
    ['squad', 'squad'],
  ])('reads the training dataset %s', async (written, id) => {
    expect((await searchFor({ trained_on_dataset: written })).sent).toEqual([
      `filter=dataset:${id}`,
    ]);
  });

  it.each([
    '2212.04356',
    'arXiv:2212.04356',
    'arxiv:2212.04356v3',
    'https://arxiv.org/abs/2212.04356v1',
    'https://arxiv.org/pdf/2212.04356',
  ])('reads the paper %s', async (written) => {
    expect((await searchFor({ arxiv_id: written })).sent).toEqual(['filter=arxiv:2212.04356']);
  });

  it.each([
    [{ query: 'x'.repeat(201) }],
    [{ author: 'x'.repeat(97) }],
    [{ task: 'x'.repeat(201) }],
    [{ library: 'x'.repeat(201) }],
    [{ language: 'x'.repeat(201) }],
    [{ license: 'x'.repeat(201) }],
    [{ base_model: 'x'.repeat(301) }],
    [{ trained_on_dataset: 'x'.repeat(301) }],
    [{ arxiv_id: 'x'.repeat(301) }],
    [{ tags: ['gguf', 'x'.repeat(301)] }],
    [{ cursor: 'x'.repeat(6_001) }],
    [{ sort: 'size' }],
    [{ base_model: 'a/b', base_model_relation: 'distilled' }],
    [{ min_parameters: -1 }],
    [{ max_parameters: 1.5 }],
    [{ limit: 0 }],
    [{ tags: Array.from({ length: 11 }, (_, index) => `tag-${index}`) }],
    [{ licence: 'mit' }],
  ])('refuses arguments outside the schema without a request: %j', async (args) => {
    const failure = await failTool(searchModels, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(Object.keys(args).at(-1));
    expect(hub.requests()).toEqual([]);
  });
});

describe('filter values', () => {
  it.each([
    [{ task: 'pipeline_tag:fill-mask' }, 'pipeline_tag=fill-mask'],
    [{ task: 'Text-to-Speech' }, 'pipeline_tag=text-to-speech'],
    [{ library: 'library:PyTorch' }, 'filter=pytorch'],
    [{ library: 'Sentence Transformers' }, 'filter=sentence-transformers'],
    [{ license: 'license:mit' }, 'filter=license:mit'],
    [{ license: 'LLAMA3.1' }, 'filter=license:llama3.1'],
    [{ language: 'norwegian bokm'.concat(String.fromCharCode(0xe5), 'l') }, 'filter=nb'],
  ])('reads %j by the published lists', async (args, sent) => {
    expect((await searchFor(args)).sent).toEqual([sent]);
  });

  it('reads each list once a day, however many searches use it', async () => {
    const args = { task: 'fill-mask', library: 'gguf', language: 'ja', license: 'mit' };
    await searchFor(args);
    await searchFor({ ...args, query: 'another' });
    expect(hub.tagListRequests().sort()).toEqual([
      'language',
      'library',
      'license',
      'pipeline_tag',
    ]);
    expect(hub.requests()).toHaveLength(2);
  });

  it('sends a value missing from its list as written, without comment when rows match', async () => {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage));
    const { data } = await callList(searchModels, { library: 'Model Optimizer' });
    expect(filtersOf(hub.requests()[0])).toEqual(['filter=Model Optimizer']);
    expect(data.appliedFilters).toEqual(['library=Model Optimizer']);
    expect(data.notice).toBeUndefined();
  });

  it('searches on when no list can be loaded', async () => {
    hub.answerTagLists('model', { pipeline_tag: 404, library: 404, language: 404, license: 404 });
    hub.answer(PATH, json(modelsPage));
    const { data } = await callList(searchModels, {
      task: 'fill-mask',
      library: 'library:gguf',
      language: 'English',
      license: 'MIT',
    });
    expect(filtersOf(hub.requests()[0])).toEqual([
      'filter=English',
      'filter=gguf',
      'filter=license:MIT',
      'pipeline_tag=fill-mask',
    ]);
    expect(data.models).toHaveLength(6);
    expect(data.notice).toBeUndefined();
  });

  it('stops when the caller cancels while a list loads', async () => {
    const controller = new AbortController();
    hub.answer('/api/models-tags-by-type', () => {
      controller.abort();
      return Response.json({ library: [] });
    });
    const failure = await failTool(
      searchModels,
      { library: 'gguf' },
      { signal: controller.signal },
    );
    expect(failure.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(hub.requests()).toEqual([]);
  });
});

describe('rows', () => {
  it('gives each field the Hub has, on both surfaces', async () => {
    hub.answer(PATH, json(modelsPage.slice(0, 2)));
    const { content, data } = await callList(searchModels);
    expect(data.models).toStrictEqual([
      {
        repo_id: 'openai/whisper-large-v3-turbo',
        task: 'automatic-speech-recognition',
        library: 'transformers',
        licenses: ['mit'],
        gated: 'no',
        parameter_count: 808_878_080,
        base_model_relation: 'finetune',
        base_models: ['openai/whisper-large-v3'],
        downloads_30d: 4_463_707,
        downloads_all_time: 134_095_229,
        likes: 3_562,
        trending_score: 17,
        created_at: '2024-10-01T07:39:28.000Z',
        last_modified: '2024-10-04T14:51:11.000Z',
      },
      {
        repo_id: 'google/embeddinggemma-300m',
        task: 'sentence-similarity',
        library: 'sentence-transformers',
        licenses: ['gemma'],
        gated: 'manual',
        parameter_count: 302_863_104,
        downloads_30d: 1_500_350,
        downloads_all_time: 24_076_211,
        likes: 2_161,
        trending_score: 4,
        created_at: '2025-07-17T19:53:55.000Z',
        last_modified: '2025-09-25T15:11:17.000Z',
      },
    ]);
    expect(content.opening).toEqual({ 'Models on this page': '2' });
    expect(content.rows[0]).toEqual({
      title: 'openai/whisper-large-v3-turbo',
      prose: [],
      fields: {
        Task: 'automatic-speech-recognition',
        Library: 'transformers',
        License: 'mit',
        Gated: 'no',
        Parameters: '808878080',
        'Base model relation': 'finetune',
        'Base models': 'openai/whisper-large-v3',
        'Downloads (30 days)': '4463707',
        'Downloads (all time)': '134095229',
        Likes: '3562',
        'Trending score': '17',
        Created: '2024-10-01T07:39:28.000Z',
        Modified: '2024-10-04T14:51:11.000Z',
      },
    });
  });

  it('writes a heading and lines of labeled values for each model', async () => {
    hub.answer(PATH, json(modelsPage.slice(4, 5)));
    const { blocks } = await callTool(searchModels);
    expect(blocks[0]).toBe(
      [
        '**Models on this page:** 1',
        '',
        '### example-org/document-models',
        '**Library:** transformers | **License:** cdla-permissive-2.0, apache-2.0 | **Gated:** no',
        '**Downloads (30 days):** 1856602 | **Downloads (all time):** 30791875 | **Likes:** 229 | **Trending score:** 2 | **Created:** 2024-07-02T12:26:11.000Z | **Modified:** 2025-12-03T10:16:37.000Z',
      ].join('\n'),
    );
    expect(blocks[1]?.trim()).toBe('**Sorted by:** `downloads`\n**Filters:** none');
  });

  it('shows the same values on both surfaces for rows of every shape', async () => {
    hub.answer(PATH, json(modelsPage));
    const { content, data } = await callList(searchModels);
    expect(data.models).toHaveLength(6);
    expect(content.rows).toEqual(data.models.map(shown));
  });

  it('leaves out what the Hub leaves out, and never reads it as zero, false, or no', async () => {
    hub.answer(PATH, json([{ id: 'example-org/bare' }]));
    const { content, data } = await callList(searchModels);
    expect(data.models).toStrictEqual([{ repo_id: 'example-org/bare', licenses: [] }]);
    expect(content.rows).toEqual([
      { title: 'example-org/bare', prose: [], fields: { License: 'not declared' } },
    ]);
  });

  it('says none for a base model list that is empty', async () => {
    hub.answer(PATH, json([{ id: 'a/b', baseModels: { relation: 'merge', models: [] } }]));
    const { content, data } = await callList(searchModels);
    expect(data.models[0]).toMatchObject({ base_model_relation: 'merge', base_models: [] });
    expect(content.rows[0]?.fields).toMatchObject({ 'Base models': 'none' });
  });

  it('carries text that looks like Markdown unchanged in every field', async () => {
    hub.answer(
      PATH,
      json([
        {
          id: HOSTILE_LINE,
          pipeline_tag: HOSTILE_TEXT,
          library_name: HOSTILE_TEXT,
          tags: [`license:${HOSTILE_TEXT}`, `license:${HOSTILE_LINE}`],
          gated: HOSTILE_TEXT,
          safetensors: { total: 1 },
          baseModels: { relation: HOSTILE_TEXT, models: [{ id: HOSTILE_TEXT }, { id: 'x' }] },
          downloads: 0,
          downloadsAllTime: 2,
          likes: 3,
          trendingScore: 0.5,
          createdAt: HOSTILE_TEXT,
          lastModified: HOSTILE_TEXT,
        },
        modelsPage[0],
      ]),
    );
    const { content, data } = await callList(searchModels);
    const [hostile] = data.models;
    expect(Object.keys(hostile ?? {}).sort()).toEqual(
      Object.keys(searchModels.output.shape.models.element.shape).sort(),
    );
    expect(hostile).toMatchObject({
      repo_id: HOSTILE_LINE,
      task: HOSTILE_TEXT,
      licenses: [HOSTILE_TEXT, HOSTILE_LINE],
      base_models: [HOSTILE_TEXT, 'x'],
    });
    expect(content.rows).toEqual(data.models.map(shown));
  });
});

describe('pages', () => {
  it('gives a cursor on a full page that more rows follow', async () => {
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchModels, { limit: 6 });
    expect(data.models).toHaveLength(6);
    expect(data.next_cursor).toMatch(/^[\w-]+$/);
    expect(data.notice).toBeUndefined();
  });

  it('gives none on a page shorter than its limit', async () => {
    hub.answer(PATH, json(modelsPage));
    const { data } = await callList(searchModels, { limit: 7 });
    expect(data).not.toHaveProperty('next_cursor');
    expect(data).not.toHaveProperty('notice');
  });

  it('says that nothing matched on an empty first page', async () => {
    hub.answer(PATH, json([]));
    const { content, data } = await callList(searchModels);
    expect(data).toEqual({
      models: [],
      appliedSort: 'downloads',
      appliedFilters: [],
      notice: 'No models matched.',
    });
    expect(content.opening).toEqual({ 'Models on this page': '0' });
    expect(content.rows).toEqual([]);
  });

  it('says that an empty later page follows the last one', async () => {
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }), json([]));
    const args = { query: 'whisper', author: 'openai' };
    const first = await callList(searchModels, args);
    const { data } = await callList(searchModels, { ...args, cursor: first.data.next_cursor });
    expect(data).toEqual({
      models: [],
      appliedSort: 'downloads',
      appliedFilters: ['query=whisper', 'author=openai'],
      notice: 'This page is empty: the previous page was the last.',
    });
  });

  it('says nothing about a page without rows that still has a next page', async () => {
    hub.answer(PATH, json([], { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchModels, { query: 'whisper' });
    expect(data.next_cursor).toBeDefined();
    expect(data).not.toHaveProperty('notice');
  });
});

describe('cursor', () => {
  const ARGS = { query: 'whisper', language: 'English', tags: ['gguf'] };

  async function firstPage() {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchModels, ARGS);
    return data.next_cursor;
  }

  it('repeats the request with the Hub token added', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json(modelsPage.slice(0, 1)));
    const { data } = await callList(searchModels, { ...ARGS, cursor });
    const [first, second] = hub.requests();
    expect(second?.searchParams.get('cursor')).toBe(HUB_TOKEN);
    second?.searchParams.delete('cursor');
    expect([...(second?.searchParams ?? [])]).toEqual([...(first?.searchParams ?? [])]);
    expect(data.models).toHaveLength(1);
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('may change its limit', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json([]));
    await callList(searchModels, { ...ARGS, limit: 500, cursor });
    expect(hub.requests()[1]?.searchParams.get('limit')).toBe('500');
    expect(hub.requests()[1]?.searchParams.get('cursor')).toBe(HUB_TOKEN);
  });

  it('is good for another spelling of the same query', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json([]));
    await callList(searchModels, { query: ' whisper ', language: 'en', tags: 'gguf', cursor });
    expect(hub.requests()).toHaveLength(2);
  });

  it.each([
    [{ query: 'turbo' }],
    [{ author: 'openai' }],
    [{ task: 'fill-mask' }],
    [{ library: 'gguf' }],
    [{ language: 'ja' }],
    [{ license: 'mit' }],
    [{ base_model: 'a/b' }],
    [{ trained_on_dataset: 'a/b' }],
    [{ arxiv_id: '2212.04356' }],
    [{ min_parameters: 1 }],
    [{ max_parameters: 1 }],
    [{ gated: false }],
    [{ tags: ['custom_code'] }],
    [{ sort: 'likes' }],
  ])('is refused, without a search, once %j changes', async (change) => {
    const cursor = await firstPage();
    const failure = await failTool(searchModels, { ...ARGS, ...change, cursor });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toHaveLength(1);
  });

  it('is refused when it is not one this tool gave', async () => {
    const failure = await failTool(searchModels, { cursor: 'garbage' });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toEqual([]);
  });

  it('is refused when the Hub refuses it', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, new Response(errors.invalidSearchCursor.body, errors.invalidSearchCursor));
    const failure = await failTool(searchModels, { ...ARGS, cursor });
    expectFailure(failure, refused('invalid_cursor'));
  });
});

describe('limit', () => {
  it('is served at 1,000 when it is higher, and says so', async () => {
    hub.answer(PATH, json(modelsPage));
    const { data } = await callList(searchModels, { limit: 5_000 });
    expect(hub.requests()[0]?.searchParams.get('limit')).toBe('1000');
    expect(data.notice).toBe('limit 5000 is above the 1000-row maximum, so 1000 was applied.');
  });

  it('is served as asked up to 1,000', async () => {
    hub.answer(PATH, json(modelsPage));
    const { data } = await callList(searchModels, { limit: 1_000 });
    expect(hub.requests()[0]?.searchParams.get('limit')).toBe('1000');
    expect(data).not.toHaveProperty('notice');
  });

  it('shares a cached page with the limit it was lowered to', async () => {
    hub.answer(PATH, json(modelsPage));
    await callList(searchModels, { limit: 1_000 });
    await callList(searchModels, { limit: 2_000 });
    expect(hub.requests()).toHaveLength(1);
  });

  it('is advertised and enforced in strict mode', async () => {
    expect(advertisedInput(strict.searchModels).properties.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 1_000,
      default: 25,
    });
    const failure = await failTool(strict.searchModels, { limit: 1_001 });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain('limit');
    expect(hub.requests()).toEqual([]);

    hub.answer(PATH, json(modelsPage));
    const { data } = await callList(strict.searchModels, { limit: 1_000 });
    expect(data).not.toHaveProperty('notice');
  });
});

describe('notice', () => {
  it.each([
    [
      { task: 'text' },
      'No models matched. "text" is not in the Hub\'s task list, which has text-classification, text-generation, text-to-speech. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: task).',
    ],
    [
      { library: 'openvino' },
      'No models matched. "openvino" is not in the Hub\'s library list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).',
    ],
    [
      { license: 'license:cc by' },
      'No models matched. "cc by" is not in the Hub\'s license list, which has cc-by-4.0. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: license).',
    ],
    [
      { language: 'Klingon' },
      'No models matched. "Klingon" is not in the Hub\'s language list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: language).',
    ],
    [
      { author: 'OpenAI' },
      'No models matched. author must match the namespace exactly, including case.',
    ],
    [
      { query: 'speech to text' },
      'No models matched. query matches words in repository IDs, not card text; try fewer words.',
    ],
    [
      { trained_on_dataset: 'example-org/speech' },
      'No models matched. Authors type dataset IDs by hand, so try the name without its namespace.',
    ],
    [
      { gated: true, license: 'mit' },
      'No models matched. Filters combine with AND; drop one and search again.',
    ],
    [{ license: 'mit' }, 'No models matched.'],
  ])('explains why %j matched nothing', async (args, notice) => {
    expect((await searchFor(args)).data.notice).toBe(notice);
  });

  it('says how a language name was read, with rows or without', async () => {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage), json([]));
    const matched = await callList(searchModels, { language: 'English' });
    expect(matched.data.notice).toBe('Language "English" was read as en; eng is also in use.');
    const empty = await callList(searchModels, { language: 'english', limit: 1 });
    expect(empty.data.notice).toBe(
      'Language "english" was read as en; eng is also in use. No models matched.',
    );
  });

  it('says nothing about a language code, or a name with one code', async () => {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage), json(modelsPage));
    expect((await callList(searchModels, { language: 'eng' })).data.notice).toBeUndefined();
    expect((await callList(searchModels, { language: 'Chinese' })).data.notice).toBeUndefined();
  });

  it('joins every fragment in order', async () => {
    hub.answerTagLists('model', { ...tagLists, license: 404 });
    hub.answer(PATH, json([]));
    const { data } = await callList(searchModels, {
      query: 'q',
      author: 'a',
      task: 'nap',
      library: 'openvino',
      language: 'German',
      license: 'mit',
      trained_on_dataset: 'c/d',
      limit: 1_001,
    });
    expect(data.notice).toBe(
      [
        'limit 1001 is above the 1000-row maximum, so 1000 was applied.',
        'Language "German" was read as de; deu is also in use.',
        'No models matched.',
        '"nap" is not in the Hub\'s task list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: task).',
        '"openvino" is not in the Hub\'s library list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).',
        'The Hub\'s license list could not be loaded, so "mit" was sent unchecked.',
        'author must match the namespace exactly, including case.',
        'query matches words in repository IDs, not card text; try fewer words.',
        'Authors type dataset IDs by hand, so try the name without its namespace.',
        'Filters combine with AND; drop one and search again.',
      ].join(' '),
    );
  });
});

describe('caller text', () => {
  it('is escaped in a notice and shown exactly among the filters', async () => {
    const { data } = await searchFor({ library: HOSTILE_LINE });
    expect(data.appliedFilters).toEqual([`library=${HOSTILE_LINE}`]);
    expect(data.notice).toContain('"\\`a\\` \\`\\`b\\`\\` \\[c\\](https://example.com)');
  });

  it('reads a line break in a filter as a space, so both surfaces show the same filter', async () => {
    const { data, sent } = await searchFor({ query: 'whisper\nturbo' });
    expect(sent).toEqual(['search=whisper turbo']);
    expect(data.appliedFilters).toEqual(['query=whisper turbo']);
  });
});

describe('failures', () => {
  it.each([
    ['invalid_repo_id', { base_model: 'not a repo' }],
    ['invalid_repo_id', { base_model: 'datasets/rajpurkar/squad' }],
    ['invalid_repo_id', { base_model: 'https://huggingface.co/openai/whisper-large-v3/tree/main' }],
    ['invalid_repo_id', { base_model: 'https://example.com/openai/whisper-large-v3' }],
    ['invalid_repo_id', { trained_on_dataset: 'https://huggingface.co/openai/whisper-large-v3' }],
    ['invalid_repo_id', { trained_on_dataset: 'a/b/c' }],
    ['invalid_arxiv_id', { arxiv_id: '2212.043' }],
    ['invalid_arxiv_id', { arxiv_id: 'hep-th/9901001' }],
    ['missing_base_model', { base_model_relation: 'adapter' }],
    ['missing_base_model', { base_model_relation: 'adapter', base_model: ' ' }],
    ['invalid_parameter_range', { min_parameters: 2, max_parameters: 1 }],
  ] as const)('gives %s for %j, without a request', async (reason, args) => {
    expectFailure(await failTool(searchModels, args), refused(reason));
    expect(hub.requests()).toEqual([]);
  });

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(PATH, quotaSpent(118));
    const failure = await failTool(searchModels);
    expectFailure(failure, {
      code: JsonRpcErrorCode.RateLimited,
      reason: 'rate_limited',
      recovery: RECOVERY.rate_limited,
    });
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });
});
