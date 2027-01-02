/**
 * @fileoverview Tests for hfhub_search_models, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/search-models.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import modelsPage from '../fixtures/huggingface-hub/search-models.json' with { type: 'json' };
import tagLists from '../fixtures/huggingface-hub/vocabulary-models.json' with { type: 'json' };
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
  never,
  quotaSpent,
  readMarkdown,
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
  invalid_author:
    'Pass the namespace before the slash as author, or the whole repository ID as query.',
  invalid_filter:
    'Pass a value after the prefix or omit the filter. Check hfhub_lookup_vocabulary for values.',
  invalid_repo_id:
    'Pass base_model as hfhub_search_models returns repo_id, and trained_on_dataset as hfhub_search_datasets returns it.',
  invalid_query:
    'Pass a word from the repository ID as query, or omit query to search with the other filters alone, then call hfhub_search_models again.',
  invalid_arxiv_id:
    'Pass arxiv_id as four digits, a dot, and four or five digits, such as 2401.12345, then call hfhub_search_models again.',
  missing_base_model:
    "Add base_model with the parent model's ID, or drop base_model_relation, then call hfhub_search_models again.",
  invalid_parameter_range:
    'Set min_parameters at or below max_parameters and call hfhub_search_models again.',
  unknown_inference_provider:
    'Call hfhub_search_models again with a provider name from the message. If it lists none, pass all as inference_provider and read the names in live_providers.',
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
  library: 'Primary library',
  licenses: 'License',
  gated: 'Gated',
  parameter_count: 'Parameters',
  base_model_relation: 'Base model relation',
  base_models: 'Base models',
  live_providers: 'Live providers',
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

/** The record a search reads for its base model, which gives the ID the model has now. */
const recordOf = (id: string) => json({ id, private: false });

/**
 * Runs a search that matches one model, and gives back what it sent.
 *
 * @param parent - The ID `base_model` is read as, when `args` has one.
 */
async function searchFor(args: Record<string, unknown>, parent?: string) {
  hub.answerTagLists('model', tagLists);
  if (parent !== undefined) hub.answer(`/api/models/${parent}`, recordOf(parent));
  hub.answer(PATH, json([{ id: 'a/b' }]));
  const { data } = await callList(searchModels, args);
  const url = hub.requests().at(-1);
  return { data, sent: filtersOf(url), url };
}

/**
 * Runs a search that matches nothing.
 *
 * @param lookups - The answers to what it asks about its names, by path.
 */
async function matchNothing(args: Record<string, unknown>, lookups: Record<string, Answer> = {}) {
  hub.answerTagLists('model', tagLists);
  hub.answer(PATH, json([]));
  for (const [path, answer] of Object.entries(lookups)) hub.answer(path, answer);
  return (await callList(searchModels, args)).data;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(searchModels).toMatchObject({
      name: 'hfhub_search_models',
      title: 'Search Hub models',
      description:
        "Search public models on the Hugging Face Hub by task, library tag, language, license, author, base model, training dataset, paper, parameter count, gating, or the hosted API that serves them, and rank them by downloads, likes, trend, or date. Filters combine with AND. The query matches words in repository IDs, not model card text. Each row gives the model's task, primary library, declared license, gating, parameter count, base model, live inference providers, downloads, and likes. The Hub reports no match total; next_cursor can lead to an empty page. Get exact task, library, license, and language values from hfhub_lookup_vocabulary, and open one model with hfhub_get_repo, which also says when the author names a newer version.",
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
      inference_provider: described({ ...text, maxLength: 600 }),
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
      'expand[]=inferenceProviderMapping',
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
      { inference_provider: 'deepinfra' },
      ['inference_provider=deepinfra'],
      ['inference_provider=deepinfra'],
    ],
    [
      { tags: ['custom_code', 'region:us'] },
      ['filter=custom_code', 'filter=region:us'],
      ['tags=custom_code', 'tags=region:us'],
    ],
  ];

  it.each(EACH_FILTER)('sends %j alone', async (args, sent, appliedFilters) => {
    const search = await searchFor(args, args.base_model as string | undefined);
    expect(search.sent).toEqual(sent);
    expect(search.data.appliedFilters).toEqual(appliedFilters);
  });

  it('sends every filter at once', async () => {
    const args = {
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
      inference_provider: 'Fal AI, cohere',
      tags: ['gguf'],
    };
    const { data, sent } = await searchFor(args, args.base_model);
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
      'inference_provider=fal-ai,cohere',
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
      'inference_provider=fal-ai,cohere',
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
      inference_provider: ' \n',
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
    [{ sort: 'Trending' }, 'sort=trendingScore', undefined],
    [
      { base_model: 'a/b', base_model_relation: 'Fine-Tune' },
      'filter=base_model:finetune:a/b',
      'a/b',
    ],
    [
      { base_model: 'a/b', base_model_relation: ' QUANTIZED ' },
      'filter=base_model:quantized:a/b',
      'a/b',
    ],
  ])('folds the spelling of an enum: %j', async (args, param, parent) => {
    const { url } = await searchFor(args, parent);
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

  it.each([
    ['Fal AI', 'fal-ai'],
    ['fal_ai', 'fal-ai'],
    ['HF  Inference', 'hf-inference'],
    ['fal\u2011ai', 'fal-ai'],
    ['\u201cfal ai\u201d', 'fal-ai'],
    [' cerebras , cohere ', 'cerebras,cohere'],
    ['cerebras,,cohere,', 'cerebras,cohere'],
    ['cerebras,\ncohere', 'cerebras,cohere'],
    ['Fal AI,fal-ai,cohere', 'fal-ai,cohere'],
    ['"Fal AI", "Cohere"', 'fal-ai,cohere'],
    ['ALL', 'all'],
    ['all,cerebras', 'all'],
    ['cerebras, All', 'all'],
    ['all,all', 'all'],
    ['allenai', 'allenai'],
  ])('reads the inference provider %j as %s', async (inference_provider, names) => {
    const { data, sent } = await searchFor({ inference_provider });
    expect(sent).toEqual([`inference_provider=${names}`]);
    expect(data.appliedFilters).toEqual([`inference_provider=${names}`]);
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
  ])('reads the base model %s', async (written, id) => {
    const { data, sent } = await searchFor({ base_model: written }, id);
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
    'https://huggingface.co/papers/2212.04356',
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
    [{ inference_provider: 'x'.repeat(601) }],
    [{ inference_provider: ['groq'] }],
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
    [{ license: 'Apache License 2.0' }, 'filter=license:apache-2.0'],
    [{ language: 'norwegian bokm'.concat(String.fromCharCode(0xe5), 'l') }, 'filter=nb'],
  ])('reads %j by the published lists', async (args, sent) => {
    expect((await searchFor(args)).sent).toEqual([sent]);
  });

  it.each<[Record<string, unknown>, string, string, string?]>([
    [
      { query: '\u201cwhisper\u201d large\u2011v3' },
      'search=whisper large-v3',
      'query=whisper large-v3',
    ],
    [
      { author: '\u201csentence\u2011transformers\u201d' },
      'author=sentence-transformers',
      'author=sentence-transformers',
    ],
    [{ license: '\u201capache\u20112.0\u201d' }, 'filter=license:apache-2.0', 'license=apache-2.0'],
    [{ license: 'my\u2011licence' }, 'filter=license:my-licence', 'license=my-licence'],
    [{ language: 'Norwegian Bokmal' }, 'filter=nb', 'language=nb'],
    [
      { base_model: 'openai/whisper\u2011large-v3' },
      'filter=base_model:openai/whisper-large-v3',
      'base_model=openai/whisper-large-v3',
      'openai/whisper-large-v3',
    ],
    [
      { trained_on_dataset: '"example\u2011org/speech"' },
      'filter=dataset:example-org/speech',
      'trained_on_dataset=example-org/speech',
    ],
    [
      { tags: ['\u201ca\u2013b\u201d'] },
      'filter=\u201ca\u2013b\u201d',
      'tags=\u201ca\u2013b\u201d',
    ],
  ])('sends the pasted characters of %j as %s', async (args, sent, applied, parent) => {
    const search = await searchFor(args, parent);
    expect(search.sent).toEqual([sent]);
    expect(search.data.appliedFilters).toEqual([applied]);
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
    expect(data.notice).toBe(
      'The Hub\'s language list could not be loaded, so "English" was sent unchecked.',
    );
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

describe('base model', () => {
  const FORMER = 'bert-base-uncased';
  const CURRENT = 'google-bert/bert-base-uncased';
  const toCurrent = () => movedTo(`/api/models/${CURRENT}`);
  const unreadable = () => new Response('', { status: 403 });
  const UNCHECKED = `The current ID of base_model could not be checked, so "${FORMER}" was sent as written. A former ID, or one in another case, finds only a part of its models or none: search again to check it.`;

  const LATER_UNCHECKED = `The current ID of base_model could not be read, and this cursor may belong to the list by that ID. Call hfhub_search_models again with the same arguments.`;

  it('is searched for under its current ID when the caller gives a former one', async () => {
    hub.answer(`/api/models/${FORMER}`, toCurrent());
    const { data, sent } = await searchFor(
      { base_model: 'bert-base-uncased', base_model_relation: 'finetune' },
      CURRENT,
    );
    expect(sent).toEqual([`filter=base_model:finetune:${CURRENT}`]);
    expect(data.appliedFilters).toEqual([`base_model=${CURRENT}`, 'base_model_relation=finetune']);
  });

  it('says how to list the models still linked to the former ID it was given, and that call finds them', async () => {
    hub.answer(`/api/models/${FORMER}`, toCurrent());
    const { data } = await searchFor({ base_model: FORMER, author: 'c' }, CURRENT);
    expect(data.notice).toBe(
      `base_model was read as ${CURRENT}, the current ID of ${FORMER}. Models can still be linked to the former ID alone: to list those, search again without base_model and with base_model:${FORMER} in tags.`,
    );
    const { sent } = await searchFor({ author: 'c', tags: [`base_model:${FORMER}`] });
    expect(sent).toEqual(['author=c', `filter=base_model:${FORMER}`]);
  });

  it('names the relation in that tag, and the input that cannot stay without a base model', async () => {
    hub.answer(`/api/models/${CURRENT}`, recordOf(CURRENT));
    const { notice } = await matchNothing(
      { base_model: FORMER, base_model_relation: 'adapter' },
      { [`/api/models/${FORMER}`]: toCurrent() },
    );
    expect(notice).toBe(
      `No models matched. base_model was read as ${CURRENT}, the current ID of ${FORMER}. Models can still be linked to the former ID alone: to list those, search again without base_model and base_model_relation and with base_model:adapter:${FORMER} in tags. Filters combine with AND; drop one and search again.`,
    );
  });

  it('says nothing of an ID that differs from the current one in case alone, which no model is linked to', async () => {
    hub.answer(
      '/api/models/OPENAI/Whisper-large-v3',
      movedTo('/api/models/openai/whisper-large-v3'),
    );
    const { data } = await searchFor(
      { base_model: 'OPENAI/Whisper-large-v3' },
      'openai/whisper-large-v3',
    );
    expect(data.appliedFilters).toEqual(['base_model=openai/whisper-large-v3']);
    expect(data).not.toHaveProperty('notice');
  });

  it('is looked up once for the pages of a list, and a cursor is good for either ID', async () => {
    hub.answer(`/api/models/${FORMER}`, toCurrent());
    hub.answer(`/api/models/${CURRENT}`, recordOf(CURRENT));
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }), json([]), json([]));
    const former = { base_model: FORMER };
    const { next_cursor: cursor } = (await callList(searchModels, former)).data;
    const later = await callList(searchModels, { ...former, cursor });
    expect(later.data.appliedFilters).toEqual([`base_model=${CURRENT}`]);
    await callList(searchModels, { base_model: CURRENT, limit: 1, cursor });
    expect(hub.requests()).toHaveLength(5);
  });

  it.each([
    ['missing', errors.repoNotFound],
    [
      'disabled',
      {
        body: '',
        status: 403,
        headers: { 'x-error-message': 'Access to this resource is disabled.' },
      },
    ],
  ])('is sent as written when it is %s, and an empty page says so', async (_case, answer) => {
    const data = await matchNothing(
      { base_model: 'a/b' },
      { '/api/models/a/b': new Response(answer.body, answer) },
    );
    expect(filtersOf(hub.requests()[1])).toEqual(['filter=base_model:a/b']);
    expect(data.notice).toBe(
      'No models matched. The Hub has no public model "a/b", so check the spelling of base_model, unless the model was deleted or made private: links to it still match.',
    );
  });

  it('is sent as written when its current ID cannot be read, and the notice says what that costs', async () => {
    hub.answer(`/api/models/${FORMER}`, unreadable(), unreadable());
    const { data, sent } = await searchFor({ base_model: FORMER });
    expect(sent).toEqual([`filter=base_model:${FORMER}`]);
    expect(data.models).toHaveLength(1);
    expect(data.appliedFilters).toEqual([`base_model=${FORMER}`]);
    expect(data.notice).toBe(UNCHECKED);
    const empty = await matchNothing({ base_model: FORMER, limit: 1 });
    expect(empty.notice).toBe(`No models matched. ${UNCHECKED}`);
  });

  it('is sent as written after 5 seconds without an answer, and the lookup is given up', async () => {
    vi.useFakeTimers();
    let lookup: AbortSignal | undefined;
    hub.answer(`/api/models/${FORMER}`, (url, signal) => {
      lookup = signal;
      return never(url, signal);
    });
    const search = searchFor({ base_model: FORMER });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(hub.requests()).toHaveLength(1);
    expect(lookup?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(lookup?.aborted).toBe(true);
    expect((await search).data.notice).toBe(UNCHECKED);
    expect(hub.requests()).toHaveLength(2);
  });

  it('fails the search when the quota is spent, which the search would meet too', async () => {
    hub.answer(`/api/models/${FORMER}`, quotaSpent(118));
    const failure = await failTool(searchModels, { base_model: FORMER });
    expect(failure.data).toMatchObject({ reason: 'rate_limited', retryAfter: 118 });
    expect(hub.requests()).toHaveLength(1);
  });

  it('ends the call when the caller cancels during its lookup', async () => {
    const caller = new AbortController();
    hub.answer(`/api/models/${FORMER}`, () => {
      caller.abort();
      return unreadable();
    });
    const failure = await failTool(searchModels, { base_model: FORMER }, { signal: caller.signal });
    expect(failure.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(hub.requests()).toHaveLength(1);
  });

  it('continues a list that began with the ID as written, although it could be checked now', async () => {
    hub.answer(`/api/models/${FORMER}`, unreadable());
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }), json(modelsPage));
    const former = { base_model: FORMER };
    const { next_cursor: cursor } = (await callList(searchModels, former)).data;
    const { data } = await callList(searchModels, { ...former, cursor });
    expect(filtersOf(hub.requests()[2])).toEqual([
      `cursor=${HUB_TOKEN}`,
      `filter=base_model:${FORMER}`,
    ]);
    expect(data.appliedFilters).toEqual([`base_model=${FORMER}`]);
    expect(data).not.toHaveProperty('notice');
  });

  it('is not taken for a wrong cursor when a later page cannot read the ID the list began with', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    hub.answer(`/api/models/${FORMER}`, toCurrent(), unreadable());
    hub.answer(`/api/models/${CURRENT}`, recordOf(CURRENT));
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }));
    const former = { base_model: FORMER };
    const { next_cursor: cursor } = (await callList(searchModels, former)).data;
    // The record is kept for 5 minutes.
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const failure = await failTool(searchModels, { ...former, cursor });
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.message).toContain(LATER_UNCHECKED);
    expect(hub.requests()).toHaveLength(4);
  });

  it('has 5 seconds for that lookup on a later page too, since the lists and the page take their own time', async () => {
    vi.useFakeTimers();
    let lookup: AbortSignal | undefined;
    hub.answer(`/api/models/${FORMER}`, toCurrent(), (url, signal) => {
      lookup = signal;
      return never(url, signal);
    });
    hub.answer(`/api/models/${CURRENT}`, recordOf(CURRENT));
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }));
    const former = { base_model: FORMER };
    const { next_cursor: cursor } = (await callList(searchModels, former)).data;
    vi.setSystemTime(Date.now() + 5 * 60_000);
    let failure: Awaited<ReturnType<typeof failTool>> | undefined;
    const later = failTool(searchModels, { ...former, cursor }).then((result) => {
      failure = result;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(failure).toBeUndefined();
    expect(lookup?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await later;
    expect(lookup?.aborted).toBe(true);
    expect(failure?.message).toContain(LATER_UNCHECKED);
  });

  it('refuses a cursor from a search without it', async () => {
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }));
    const { next_cursor: cursor } = (await callList(searchModels, {})).data;
    hub.answer('/api/models/a/b', recordOf('a/b'));
    const failure = await failTool(searchModels, { base_model: 'a/b', cursor });
    expectFailure(failure, refused('invalid_cursor'));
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
        live_providers: ['deepinfra', 'hf-inference', 'primeintellect'],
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
        live_providers: ['hf-inference'],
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
        'Primary library': 'transformers',
        License: 'mit',
        Gated: 'no',
        Parameters: '808878080',
        'Base model relation': 'finetune',
        'Base models': 'openai/whisper-large-v3',
        'Live providers': 'deepinfra, hf-inference, primeintellect',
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
        '**Primary library:** transformers | **License:** cdla-permissive-2.0, apache-2.0 | **Gated:** no',
        '**Live providers:** none',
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

  it('names the live inference providers on a line of their own, and tells none from not said', async () => {
    const entry = (provider: string, status: string) => ({ provider, status, task: 'x' });
    hub.answer(
      PATH,
      json([
        { id: 'a/both', inferenceProviderMapping: [entry('groq', 'error'), entry('b', 'live')] },
        { id: 'a/none', inferenceProviderMapping: [entry('groq', 'error')] },
        { id: 'a/odd', inferenceProviderMapping: [entry('b', 'live'), 'groq'] },
      ]),
    );
    const { blocks, data } = await callTool(searchModels, { inference_provider: 'all' });
    expect(data.models).toStrictEqual([
      { repo_id: 'a/both', licenses: [], live_providers: ['b'] },
      { repo_id: 'a/none', licenses: [], live_providers: [] },
      { repo_id: 'a/odd', licenses: [] },
    ]);
    expect(blocks[0]).toBe(
      [
        '**Models on this page:** 3',
        '### a/both\n**License:** not declared\n**Live providers:** b',
        '### a/none\n**License:** not declared\n**Live providers:** none',
        '### a/odd\n**License:** not declared',
      ].join('\n\n'),
    );
    expect(data).not.toHaveProperty('notice');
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
          inferenceProviderMapping: [
            { provider: HOSTILE_TEXT, status: 'live' },
            { provider: 'x', status: 'live' },
          ],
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

  it('is good for another spelling of the same inference providers', async () => {
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }), json([]));
    const { data } = await callList(searchModels, { inference_provider: 'fal-ai,cohere' });
    const cursor = data.next_cursor;
    await callList(searchModels, { inference_provider: ' Fal AI , Cohere,', cursor });
    expect(filtersOf(hub.requests()[1])).toEqual([
      `cursor=${HUB_TOKEN}`,
      'inference_provider=fal-ai,cohere',
    ]);
  });

  it('is good for another spelling of the same query', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json([]));
    await callList(searchModels, { query: ' whisper ', language: 'en', tags: 'gguf', cursor });
    expect(hub.requests()).toHaveLength(2);
  });

  it('is good for the same search with pasted dashes and quotes', async () => {
    const plain = { query: 'whisper-large', author: 'a-b', license: 'my-licence', language: 'nb' };
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }), json([]));
    const { data } = await callList(searchModels, plain);
    await callList(searchModels, {
      query: '\u201cwhisper\u2011large\u201d',
      author: '"a\u2013b"',
      license: '\u201cmy\u2011licence\u201d',
      language: 'Norwegian\u2011Bokmal',
      cursor: data.next_cursor,
    });
    expect(hub.requests()[1]?.searchParams.get('cursor')).toBe(HUB_TOKEN);
  });

  it.each([
    [{ query: 'turbo' }],
    [{ author: 'openai' }],
    [{ task: 'fill-mask' }],
    [{ library: 'gguf' }],
    [{ language: 'ja' }],
    [{ license: 'mit' }],
    [{ trained_on_dataset: 'a/b' }],
    [{ arxiv_id: '2212.04356' }],
    [{ min_parameters: 1 }],
    [{ max_parameters: 1 }],
    [{ gated: false }],
    [{ inference_provider: 'groq' }],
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
    'Open--AI',
    'api/x',
    'openai/whisper',
    'hf.co',
    'www.hf.co',
    'www.huggingface.co/',
    '“openai/”/',
    'huggingface.co/',
    'https://hf.co/?abc',
    '/',
    '//',
    'hf.co//org',
    'org//',
    'hf.co/a//',
    'hf.co/models',
    'hf.co/api',
    'hf.co/spaces',
    'https://huggingface.co/datasets?x',
    'https://other.example/a',
    'hf.co/a/../b',
    'hf.co/a/b',
    '@a',
    'a..b',
    'two words',
  ])('refuses malformed author %j before any request', async (author) => {
    expectFailure(
      await failTool(searchModels, { author, task: 'text', base_model: 'a/b' }),
      refused('invalid_author'),
    );
    expect(hub.requests()).toEqual([]);
    expect(hub.tagListRequests()).toEqual([]);
  });

  it.each([
    ['task', 'pipeline_tag:'],
    ['library', '“library:”'],
    ['library', 'library: “ ”'],
    ['library', '“library: “””'],
    ['language', 'LANGUAGE: '],
    ['license', '“license: ”'],
  ])('refuses an empty %s filter', async (kind, value) => {
    hub.answerTagLists('model', { ...tagLists, license: 404 });
    expectFailure(await failTool(searchModels, { [kind]: value }), {
      ...refused('invalid_filter'),
      recovery: `Pass a value for ${kind} or omit it. Check hfhub_lookup_vocabulary (repo_type: model, kind: ${kind}) for values.`,
    });
    expect(hub.requests()).toEqual([]);
  });

  it('binds the cursor to the normalized profile and query', async () => {
    hub.answer(PATH, json([{ id: 'a/b' }], { nextCursor: HUB_TOKEN }), json([]));
    const first = await callList(searchModels, {
      author: '“https://hf.co/A–b/?q=1#x”',
      query: '“fíne–web”',
    });
    expect(first.data.appliedFilters).toEqual(['query=fíne-web', 'author=A-b']);
    expect(filtersOf(hub.requests()[0])).toEqual(['author=A-b', 'search=fíne-web']);
    const second = await callList(searchModels, {
      author: 'A-b/',
      query: 'fíne-web',
      cursor: first.data.next_cursor,
    });
    expect(second.data.notice).toBe('This page is empty: the previous page was the last.');
  });

  it('keeps punctuation after removing the prefix and quotes', async () => {
    const { data, sent } = await searchFor({ library: 'library:“–”' });
    expect(sent).toEqual(['filter=-']);
    expect(data.appliedFilters).toEqual(['library=-']);
  });

  it('keeps model accents, punctuation tags and a primary library different from its tag', async () => {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json([{ id: 'a/b', library_name: 'sentence-transformers' }]));
    const { data, content } = await callList(searchModels, {
      query: 'Whísper',
      library: 'transformers',
      tags: ['language:', '-'],
    });
    expect(data.appliedFilters).toEqual([
      'query=Whísper',
      'library=transformers',
      'tags=language:',
      'tags=-',
    ]);
    expect(data.models[0]?.library).toBe('sentence-transformers');
    expect(content.rows[0]?.fields['Primary library']).toBe('sentence-transformers');
    expect(data.notice).toBeUndefined();
  });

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
      { query: 'speech to text' },
      'No models matched. query matches words in repository IDs, not card text; try fewer words.',
    ],
    [
      { gated: true, license: 'mit' },
      'No models matched. Filters combine with AND; drop one and search again.',
    ],
    [
      { inference_provider: 'groq' },
      'No models matched. inference_provider counts only models a provider serves now, so a valid name can match none.',
    ],
    [{ license: 'mit' }, 'No models matched.'],
  ])('explains why %j matched nothing', async (args, notice) => {
    expect((await matchNothing(args)).notice).toBe(notice);
  });

  it.each<[Record<string, unknown>, Record<string, Answer>, string]>([
    [
      { author: 'OpenAI' },
      { '/api/organizations/OpenAI/overview': new Response('', { status: 403 }) },
      'author must match the namespace exactly, including case.',
    ],
    [
      { author: 'qwen' },
      { '/api/organizations/qwen/overview': json({ name: 'Qwen' }) },
      "The Hub's current name for this account is Qwen; search again with author set to it.",
    ],
    [
      { author: 'qwen' },
      {
        '/api/organizations/qwen/overview': json({
          name: 'Qwen',
          numModels: 471,
          numDatasets: 14,
          numSpaces: 34,
        }),
      },
      "The Hub's current name for this account is Qwen; search again with author set to it.",
    ],
    [
      { author: 'THUDM' },
      {
        '/api/organizations/THUDM/overview': json({
          name: 'THUDM',
          numModels: 0,
          numDatasets: 0,
          numSpaces: 1,
        }),
      },
      'The Hub has an account named THUDM, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.',
    ],
    [
      { author: 'thudm' },
      {
        '/api/organizations/thudm/overview': json({
          name: 'THUDM',
          numModels: 0,
          numDatasets: 0,
          numSpaces: 1,
        }),
      },
      "The Hub's current name for this account is THUDM, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.",
    ],
    [
      { author: 'WizardLM' },
      {
        '/api/organizations/WizardLM/overview': new Response(
          errors.organizationNotFound.body,
          errors.organizationNotFound,
        ),
        '/api/users/WizardLM/overview': json({
          user: 'WizardLM',
          numModels: 0,
          numDatasets: 0,
          numSpaces: 0,
        }),
      },
      'The Hub has an account named WizardLM, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.',
    ],
    [
      { author: 'ExampleOrg' },
      {
        '/api/organizations/ExampleOrg/overview': json({
          name: 'ExampleOrg',
          numModels: null,
          numDatasets: '0',
          numSpaces: 0,
        }),
      },
      'author is spelled correctly: the Hub has an account named ExampleOrg.',
    ],
    [
      { trained_on_dataset: 'HuggingfaceFW/fineweb' },
      {
        '/api/datasets/HuggingfaceFW/fineweb': movedTo('/api/datasets/HuggingFaceFW/fineweb'),
        '/api/datasets/HuggingFaceFW/fineweb': json({ id: 'HuggingFaceFW/fineweb' }),
      },
      "The Hub's current ID for this dataset is HuggingFaceFW/fineweb; search again with trained_on_dataset set to it.",
    ],
  ])(
    'names what the Hub has in place of %j, and keeps the filter as it was sent',
    async (args, lookups, text) => {
      const data = await matchNothing(args, lookups);
      expect(data.notice).toBe(`No models matched. ${text}`);
      expect(data.appliedFilters).toEqual(
        Object.entries(args).map(([name, value]) => `${name}=${value}`),
      );
    },
  );

  it('reuses one overview lookup across exact and wrong-case empty model searches', async () => {
    hub.answer(PATH, json([]), json([]));
    hub.answer(
      '/api/organizations/THUDM/overview',
      json({ name: 'THUDM', numModels: 0, numDatasets: 0, numSpaces: 1 }),
    );
    const exact = await callList(searchModels, { author: 'THUDM' });
    expect(exact.data.notice).toBe(
      'No models matched. The Hub has an account named THUDM, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.',
    );
    const lower = await callList(searchModels, { author: 'thudm' });
    expect(lower.data.notice).toBe(
      "No models matched. The Hub's current name for this account is THUDM, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.",
    );
    expect(hub.requests().map(({ pathname }) => pathname)).toEqual([
      PATH,
      '/api/organizations/THUDM/overview',
      PATH,
    ]);
  });

  it.each(['THUDM/LongBench', 'squad'])(
    'says that the rows for the dataset %s cover one spelling of several',
    async (trained_on_dataset) => {
      const { data } = await searchFor({ trained_on_dataset });
      expect(data.models).toHaveLength(1);
      expect(data.notice).toBe(
        "Rows cover one spelling of trained_on_dataset. Authors type a dataset's current ID, a former one, or its name without the namespace, so search the other spellings too for a complete list.",
      );
      expect(hub.requests()).toHaveLength(1);
    },
  );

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

  const LOOKUP = 'Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: language).';

  it.each([
    ['en', 'Language en is also tagged eng, so search that code too for a complete list.'],
    ['eng', 'Language eng is also tagged en, so search that code too for a complete list.'],
    [
      'jp',
      'The Hub lists jp without a language name, so authors may use another code. Look the language up by its English name with hfhub_lookup_vocabulary (repo_type: model, kind: language).',
    ],
  ])('says that a search by the code %s can be a part of the answer', async (language, text) => {
    hub.answerTagLists('model', {
      ...tagLists,
      language: [...tagLists.language, { id: 'jp', label: 'jp', type: 'language' }],
    });
    hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }), json([]), json(modelsPage));
    const first = await callList(searchModels, { language });
    expect(first.data.notice).toBe(text);
    expect(first.data.appliedFilters).toEqual([`language=${language}`]);
    const empty = await callList(searchModels, { language, limit: 1 });
    expect(empty.data.notice).toBe(`No models matched. ${text}`);
    const later = await callList(searchModels, { language, cursor: first.data.next_cursor });
    expect(later.data.models).toHaveLength(6);
    expect(later.data.notice).toBeUndefined();
  });

  it.each([
    ['Farsi', 'Farsi', ''],
    ['zh-CN', 'zh-CN', ', which has zh'],
    ['\u201czh\u2011CN\u201d', 'zh-CN', ', which has zh'],
  ])('says what the rows of the unlisted language %j are', async (language, sent, similar) => {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage), json([]));
    const matched = await callList(searchModels, { language });
    expect(matched.data.notice).toBe(
      `"${sent}" is not in the Hub's language list${similar}, so these rows are only repositories tagged with exactly that text. ${LOOKUP}`,
    );
    expect(filtersOf(hub.requests()[0])).toEqual([`filter=${sent}`]);
    const empty = await callList(searchModels, { language, limit: 1 });
    expect(empty.data.notice).toBe(
      `No models matched. "${sent}" is not in the Hub's language list${similar}. ${LOOKUP}`,
    );
  });

  it('says nothing about a language with one code, by name or by code', async () => {
    hub.answerTagLists('model', tagLists);
    hub.answer(PATH, json(modelsPage), json(modelsPage));
    for (const language of ['Chinese', 'no']) {
      const { data } = await callList(searchModels, { language });
      expect(data.models).toHaveLength(6);
      expect(data.notice).toBeUndefined();
    }
  });

  it('joins every fragment in order', async () => {
    hub.answerTagLists('model', { ...tagLists, license: 404 });
    hub.answer(PATH, json([]));
    hub.answer('/api/organizations/a/overview', new Response('', { status: 403 }));
    hub.answer('/api/datasets/c/d', json({ id: 'c/d' }));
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
        'Authors type dataset IDs by hand, so try a former ID, or the name without its namespace.',
        'Filters combine with AND; drop one and search again.',
      ].join(' '),
    );
  });
});

describe('caller text', () => {
  it('is escaped in a notice and shown exactly among the filters', async () => {
    const data = await matchNothing({ library: HOSTILE_LINE });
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
    ['unknown_inference_provider', { inference_provider: ',' }],
    ['unknown_inference_provider', { inference_provider: ' , ,\t, ' }],
    ['invalid_query', { query: '...' }],
    ['invalid_query', { query: '\u201c\u201d' }],
    ['invalid_query', { query: '-', author: 'openai', task: 'text-generation' }],
    ['invalid_query', { query: '\u2014', cursor: 'garbage', inference_provider: 'groq' }],
  ] as const)('gives %s for %j, without a request', async (reason, args) => {
    expectFailure(await failTool(searchModels, args), refused(reason));
    expect(hub.requests()).toEqual([]);
  });

  it.each(['llama -', 'C++'])('searches for %j, which has a letter', async (query) => {
    const { data, sent } = await searchFor({ query });
    expect(sent).toEqual([`search=${query}`]);
    expect(data.appliedFilters).toEqual([`query=${query}`]);
  });

  describe('of a search by inference provider', () => {
    const recorded = (name: keyof typeof errors) => new Response(errors[name].body, errors[name]);

    it('names the providers there are when one is unknown, on the first page and on a later one', async () => {
      const args = { inference_provider: 'Cerebras, <b>*Groq*' };
      hub.answer(PATH, json(modelsPage, { nextCursor: HUB_TOKEN }));
      const { data } = await callList(searchModels, args);
      for (const cursor of [undefined, data.next_cursor]) {
        hub.answer(PATH, recorded('unknownProvider'));
        const failure = await failTool(searchModels, { ...args, limit: 3, cursor });
        expectFailure(failure, refused('unknown_inference_provider'));
        const message =
          /^Hugging Face has no inference provider "<b>\*groq\*"\. The names it takes include baseten, .*, tencent, and all for any of them\.$/;
        expect(failure.message).toMatch(message);
        expect(readMarkdown(failure.text)[0]?.text).toBe(`Error: ${failure.message}`);
      }
      expect(hub.requests()).toHaveLength(3);
    });

    it('is invalid_cursor when the Hub refuses the cursor', async () => {
      const args = { inference_provider: 'cerebras' };
      hub.answer(
        PATH,
        json(modelsPage, { nextCursor: HUB_TOKEN }),
        recorded('invalidSearchCursor'),
      );
      const { data } = await callList(searchModels, args);
      const failure = await failTool(searchModels, { ...args, cursor: data.next_cursor });
      expectFailure(failure, refused('invalid_cursor'));
    });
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
