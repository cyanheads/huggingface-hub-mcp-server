/**
 * @fileoverview Tests for turning Hub responses into rows and records, run through the response schemas as the service runs them. Expected values are written out from the field tables in docs/design.md.
 * @module tests/services/huggingface-hub/normalize.test
 */

import { describe, expect, it } from 'vitest';
import {
  dropUndefined,
  type RecordSource,
  toDatasetRecord,
  toDatasetRow,
  toModelRecord,
  toModelRow,
  toRefRows,
  toSecurityScan,
  toSpaceRecord,
  toSpaceRow,
  toStringList,
  toTreeEntry,
} from '@/services/huggingface-hub/normalize.js';
import {
  DatasetRecordSchema,
  DatasetSchema,
  ModelRecordSchema,
  ModelSchema,
  RefsSchema,
  SecurityScanSchema,
  SpaceRecordSchema,
  SpaceSchema,
  TreeSchema,
} from '@/services/huggingface-hub/schemas.js';
import recordDataset from '../../fixtures/huggingface-hub/record-dataset.json' with {
  type: 'json',
};
import recordDatasetNoCard from '../../fixtures/huggingface-hub/record-dataset-no-card.json' with {
  type: 'json',
};
import recordModel from '../../fixtures/huggingface-hub/record-model.json' with { type: 'json' };
import recordModelLicenseOther from '../../fixtures/huggingface-hub/record-model-license-other.json' with {
  type: 'json',
};
import recordSpace from '../../fixtures/huggingface-hub/record-space.json' with { type: 'json' };
import refs from '../../fixtures/huggingface-hub/refs.json' with { type: 'json' };
import scanFlagged from '../../fixtures/huggingface-hub/scan-flagged.json' with { type: 'json' };
import searchDatasets from '../../fixtures/huggingface-hub/search-datasets.json' with {
  type: 'json',
};
import searchModels from '../../fixtures/huggingface-hub/search-models.json' with { type: 'json' };
import searchSpaces from '../../fixtures/huggingface-hub/search-spaces.json' with { type: 'json' };
import tree from '../../fixtures/huggingface-hub/tree.json' with { type: 'json' };
import treeLastCommits from '../../fixtures/huggingface-hub/tree-last-commits.json' with {
  type: 'json',
};

const modelRow = (repo: object) => toModelRow(ModelSchema.parse({ id: 'a/b', ...repo }));
const datasetRow = (repo: object) => toDatasetRow(DatasetSchema.parse({ id: 'a/b', ...repo }));
const spaceRow = (repo: object) => toSpaceRow(SpaceSchema.parse({ id: 'a/b', ...repo }));

const SOURCE: RecordSource = { repo_id: 'a/b', hub_url: 'https://huggingface.co/a/b' };
const modelRecord = (repo: object, source = SOURCE) =>
  toModelRecord(ModelRecordSchema.parse({ id: 'a/b', ...repo }), source);
const datasetRecord = (repo: object, source = SOURCE) =>
  toDatasetRecord(DatasetRecordSchema.parse({ id: 'a/b', ...repo }), source);
const spaceRecord = (repo: object, source = SOURCE) =>
  toSpaceRecord(SpaceRecordSchema.parse({ id: 'a/b', ...repo }), source);

describe('model rows', () => {
  it('reads a page whose rows have different shapes', () => {
    expect(searchModels.map(modelRow)).toStrictEqual([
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
      {
        repo_id: 'example-quantizer/Qwen3.8-27B-GGUF',
        licenses: ['apache-2.0'],
        gated: 'no',
        base_model_relation: 'quantized',
        base_models: ['Qwen/Qwen3.8-27B'],
        live_providers: [],
        downloads_30d: 8_680_281,
        downloads_all_time: 37_468_977,
        likes: 6_253,
        trending_score: 26,
        created_at: '2026-08-13T08:28:40.000Z',
        last_modified: '2026-11-12T02:15:52.000Z',
      },
      {
        repo_id: 'example-lab/InternVL2-1B',
        task: 'image-text-to-text',
        library: 'transformers',
        licenses: ['mit'],
        gated: 'no',
        parameter_count: 938_158_976,
        base_model_relation: 'merge',
        base_models: ['example-lab/InternViT-300M-448px', 'Qwen/Qwen2-0.5B-Instruct'],
        live_providers: [],
        downloads_30d: 775_522,
        downloads_all_time: 12_820_087,
        likes: 84,
        trending_score: 0,
        created_at: '2024-07-08T05:28:49.000Z',
        last_modified: '2025-03-25T05:55:15.000Z',
      },
      {
        repo_id: 'example-org/document-models',
        library: 'transformers',
        licenses: ['cdla-permissive-2.0', 'apache-2.0'],
        gated: 'no',
        live_providers: [],
        downloads_30d: 1_856_602,
        downloads_all_time: 30_791_875,
        likes: 229,
        trending_score: 2,
        created_at: '2024-07-02T12:26:11.000Z',
        last_modified: '2025-12-03T10:16:37.000Z',
      },
      {
        repo_id: 'openai/clip-vit-base-patch32',
        task: 'zero-shot-image-classification',
        library: 'transformers',
        licenses: [],
        gated: 'no',
        live_providers: [],
        downloads_30d: 14_963_179,
        downloads_all_time: 737_560_525,
        likes: 1_063,
        trending_score: 2,
        created_at: '2022-03-02T23:29:05.000Z',
        last_modified: '2024-02-29T09:45:55.000Z',
      },
    ]);
  });

  it('leaves out what the Hub leaves out, and never reads it as zero or false', () => {
    expect(modelRow({})).toStrictEqual({ repo_id: 'a/b', licenses: [] });
  });

  it('keeps a zero the Hub sends', () => {
    expect(modelRow({ likes: 0, downloads: 0, downloadsAllTime: 0, trendingScore: 0 })).toEqual({
      repo_id: 'a/b',
      licenses: [],
      likes: 0,
      downloads_30d: 0,
      downloads_all_time: 0,
      trending_score: 0,
    });
  });

  it('gives no parameter count for safetensors without a total', () => {
    expect(modelRow({ safetensors: { parameters: { F32: 5 } } })).not.toHaveProperty(
      'parameter_count',
    );
  });

  it('reads licenses from tags that start with license:, whole value included', () => {
    const tags = ['mit', 'license:other', 'sublicense:x', 'license:a:b', 'LICENSE:mit'];
    expect(modelRow({ tags }).licenses).toEqual(['other', 'a:b']);
  });

  it.each<[string, object[], string[]]>([
    [
      'live alone, in Hub order',
      [
        { provider: 'wavespeed', status: 'live' },
        { provider: 'replicate', status: 'staging' },
        { provider: 'fal-ai', status: 'error', previousStatus: 'live' },
        { provider: 'deepinfra', status: 'live' },
      ],
      ['wavespeed', 'deepinfra'],
    ],
    ['none, when each is in error', [{ provider: 'hf-inference', status: 'error' }], []],
    ['none, when there is none', [], []],
  ])('names the providers that are %s', (_case, inferenceProviderMapping, live) => {
    expect(modelRow({ inferenceProviderMapping })).toStrictEqual({
      repo_id: 'a/b',
      licenses: [],
      live_providers: live,
    });
  });

  it.each<[string, unknown]>([
    ['the Hub sends null', null],
    ['an entry has no name', [{ status: 'live' }, { provider: 'groq', status: 'live' }]],
    ['an entry has no status', [{ provider: 'cohere' }, { provider: 'groq', status: 'live' }]],
  ])('does not say which providers are live when %s', (_case, inferenceProviderMapping) => {
    expect(modelRow({ inferenceProviderMapping })).toStrictEqual({ repo_id: 'a/b', licenses: [] });
  });
});

describe('dataset rows', () => {
  it('reads a page whose rows have different shapes', () => {
    expect(searchDatasets.map(datasetRow)).toStrictEqual([
      {
        repo_id: 'example-org/multitask-questions',
        description:
          'Dataset Card for Multitask Questions Dataset Summary Measuring language understanding across subjects by Jordan Example and Riley Sample. This is a massive multitask test consisting of multiple-choice questions from various branches of knowledge. This covers 57… See the full description on the dataset page: https://huggingface.co/datasets/example-org/multitask-questions.',
        tasks: ['question-answering'],
        licenses: ['mit'],
        size_category: '100K<n<1M',
        main_branch_bytes: 270_035_224,
        modalities: ['text'],
        formats: ['parquet'],
        languages: ['en'],
        gated: 'no',
        downloads_30d: 1_157_376,
        downloads_all_time: 46_179_574,
        likes: 812,
        trending_score: 3,
        created_at: '2022-03-02T23:29:22.000Z',
        last_modified: '2024-03-08T20:36:26.000Z',
      },
      {
        repo_id: 'Salesforce/wikitext',
        description:
          'Dataset Card for "wikitext" The WikiText language modeling dataset is a collection of over 100 million tokens extracted from the set of verified Good and Featured articles on Wikipedia.',
        tasks: ['text-generation', 'fill-mask'],
        licenses: ['cc-by-sa-3.0', 'gfdl'],
        size_category: '1M<n<10M',
        main_branch_bytes: 643_690_517,
        modalities: ['text'],
        formats: ['parquet'],
        languages: ['en'],
        gated: 'no',
        downloads_30d: 4_398_134,
        downloads_all_time: 47_275_509,
        likes: 893,
        trending_score: 5,
        created_at: '2022-03-02T23:29:22.000Z',
        last_modified: '2024-01-04T16:49:18.000Z',
      },
      {
        repo_id: 'example-lab/egocentric-video-100k',
        description:
          'Egocentric Video 100K 🔴 RELEASE 3 IS LIVE: +10,000H ADDED. A dataset of first-person video of skilled manual work.',
        tasks: ['robotics', 'video-classification'],
        licenses: ['cc-by-4.0'],
        size_category: '1B<n<10B',
        main_branch_bytes: 121_990_961_747_235,
        modalities: ['tabular', 'text', 'timeseries', 'video'],
        formats: ['parquet'],
        languages: ['en', 'hi'],
        gated: 'auto',
        downloads_30d: 964_236,
        downloads_all_time: 1_242_973,
        likes: 136,
        trending_score: 6,
        created_at: '2026-11-12T17:23:17.000Z',
        last_modified: '2026-12-10T18:14:41.000Z',
      },
      {
        repo_id: 'example-user/sensor-logs',
        tasks: [],
        licenses: [],
        main_branch_bytes: 132_449_411_194,
        modalities: [],
        formats: [],
        languages: [],
        gated: 'manual',
        downloads_30d: 89_085,
        downloads_all_time: 89_915,
        likes: 1,
        trending_score: 0,
        created_at: '2026-10-19T19:50:17.000Z',
        last_modified: '2026-12-21T07:40:01.000Z',
      },
    ]);
  });

  it('gives empty lists and nothing else for a dataset the Hub says nothing about', () => {
    expect(datasetRow({})).toStrictEqual({
      repo_id: 'a/b',
      licenses: [],
      tasks: [],
      modalities: [],
      formats: [],
      languages: [],
    });
  });

  it.each(['', '\n\t\n', '&nbsp;', ' &nbsp;\n&nbsp; '])(
    'leaves out the blank description %j',
    (description) => {
      expect(datasetRow({ description })).not.toHaveProperty('description');
      expect(datasetRecord({ description })).not.toHaveProperty('description');
    },
  );

  it.each([
    ['Tasks &nbsp;&nbsp;&nbsp;&nbsp;\n\tFine-tuning', 'Tasks Fine-tuning'],
    ['5&nbsp;GB', '5 GB'],
    ['&nbsp;A&nbsp;', 'A'],
  ])('reads the no-break spaces in %j as spaces', (description, plain) => {
    expect(datasetRow({ description }).description).toBe(plain);
    expect(datasetRecord({ description }).description).toBe(plain);
  });

  it.each([
    'Quotes are &#039; in the tags',
    'Reasoning in <think> tags',
    'Q&A over S&P 500 filings',
    'https://example.com/?a=1&src=hub&nbsp=2',
    '&amp;nbsp stays &lt;b&gt;',
  ])('keeps %j as the Hub gives it', (description) => {
    expect(datasetRow({ description }).description).toBe(description);
    expect(datasetRecord({ description }).description).toBe(description);
  });

  it('gives every language, however many there are', () => {
    const codes = Array.from({ length: 1_813 }, (_, i) => `l${i}`);
    const row = datasetRow({ tags: codes.map((code) => `language:${code}`) });
    expect(row.languages).toEqual(codes);
  });
});

describe('Space rows', () => {
  it('reads a page whose rows have different shapes', () => {
    expect(searchSpaces.map(spaceRow)).toStrictEqual([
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
      {
        repo_id: 'example-org/drawing-demo',
        title: 'DRAW·E mini',
        sdk: 'static',
        runtime_stage: 'RUNNING',
        licenses: ['apache-2.0'],
        models: ['example-org/drawing-model'],
        datasets: [],
        likes: 5_760,
        trending_score: 0,
        created_at: '2022-04-07T00:55:48.000Z',
        last_modified: '2025-08-15T17:58:41.000Z',
      },
      {
        repo_id: 'example-lab/computer-agent',
        title: 'Computer Agent',
        sdk: 'gradio',
        runtime_stage: 'PAUSED',
        licenses: [],
        models: ['Qwen/Qwen2.5-VL-72B-Instruct'],
        datasets: ['example-user/screenshots', 'example-lab/computer-agent-logs'],
        likes: 983,
        trending_score: 0,
        created_at: '2025-03-27T16:54:19.000Z',
        last_modified: '2025-11-17T11:52:34.000Z',
      },
    ]);
  });

  it.each([
    ['no card', undefined],
    ['a null card', null],
    ['a card that is text', 'title: Demo'],
    ['a card that is a list', ['title']],
    ['an empty card', {}],
  ])('gives empty lists and nothing else for a Space with %s', (_case, cardData) => {
    expect(spaceRow({ cardData })).toStrictEqual({
      repo_id: 'a/b',
      licenses: [],
      models: [],
      datasets: [],
    });
  });

  it('reads the license from the card, as text or as a list, and never from tags', () => {
    expect(spaceRow({ cardData: { license: 'mit' } }).licenses).toEqual(['mit']);
    expect(spaceRow({ cardData: { license: ['mit', 'other'] } }).licenses).toEqual([
      'mit',
      'other',
    ]);
    expect(spaceRow({ tags: ['license:mit'], cardData: {} }).licenses).toEqual([]);
  });

  it('leaves out a title that is not text', () => {
    expect(spaceRow({ cardData: { title: null } })).not.toHaveProperty('title');
  });
});

describe('the links of a Space', () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `a/m${index}`);
  const declared = ids(363);

  it.each<[string, object, object]>([
    ['one below the limit', { list: ids(199), card: declared }, {}],
    ['one above it', { list: ids(201), card: declared }, {}],
    ['none', { list: [], card: undefined }, {}],
    ['at the limit, without a card list', { list: ids(200) }, { may_be_cut: true }],
    ['at the limit, all on the card', { list: ids(200), card: ids(200) }, { may_be_cut: true }],
    ['at the limit, with a null on the card', { list: ids(200), card: null }, { may_be_cut: true }],
    [
      'one short of the card',
      { list: ids(200), card: ids(201) },
      { may_be_cut: true, declared_count: 201 },
    ],
    [
      'far short of a card that repeats four IDs',
      { list: ids(200), card: [...ids(359), ...ids(4)] },
      { may_be_cut: true, declared_count: 359 },
    ],
    [
      'at the limit, with a longer card list only when repeats, blanks, and numbers count',
      { list: ids(200), card: [...ids(200), 'a/m0', ' ', 7, null, 'a/m1'] },
      { may_be_cut: true },
    ],
  ])('say what the Hub may have left out: %s', (_case, given, expected) => {
    const { list, card } = given as { card?: unknown; list: string[] };
    for (const [key, other] of [
      ['models', 'datasets'],
      ['datasets', 'models'],
    ] as const) {
      const limits = Object.fromEntries(
        Object.entries(expected).map(([field, value]) => [`${key}_${field}`, value]),
      );
      const space = { [key]: list, cardData: { [key]: card } };
      expect(spaceRow(space)).toStrictEqual({
        repo_id: 'a/b',
        licenses: [],
        [key]: list,
        [other]: [],
        ...limits,
      });
      expect(spaceRecord(space)).toMatchObject({ [key]: list, ...limits });
      const marks = Object.keys(spaceRecord(space)).filter((field) => /_cut$|_count$/.test(field));
      expect(marks.sort()).toEqual(Object.keys(limits).sort());
    }
  });

  it.each<[string, unknown, string[]]>([
    ['every one of its IDs', ['a/m0', 'a/m199'], []],
    ['one ID, as text', 'a/m7', []],
    ['a repeated ID', ['a/m0', 'a/m0'], []],
    ['one ID the Hub cut', ids(201), ['models']],
    ['one ID the Hub cut, behind repeats', [...ids(200), 'a/m0', 'a/cut'], ['models']],
    ['an ID in another case', ['A/m0'], ['models']],
    ['a number', ['a/m0', 7], ['models']],
    ['a null', null, []],
  ])('leave a card key unlisted unless they show %s', (_case, models, unlisted) => {
    const record = spaceRecord({ models: ids(200), cardData: { models, title: 'Demo' } });
    expect(record.unlisted_card_keys).toEqual(unlisted);
  });

  it('are checked against a card of 40,000 IDs within the time limit', () => {
    const record = spaceRecord({ models: ids(200), cardData: { models: ids(40_000) } });
    expect(record).toMatchObject({ models_declared_count: 40_000, unlisted_card_keys: ['models'] });
  });
});

describe('model records', () => {
  it('reads a gated model', () => {
    const source: RecordSource = {
      repo_id: 'meta-llama/Llama-3.1-8B-Instruct',
      requested_id: 'meta-llama/llama-3.1-8b-instruct',
      hub_url: 'https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct',
    };
    expect(modelRecord(recordModel, source)).toStrictEqual({
      repo_type: 'model',
      repo_id: 'meta-llama/Llama-3.1-8B-Instruct',
      requested_id: 'meta-llama/llama-3.1-8b-instruct',
      hub_url: 'https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct',
      commit: '0e9e39f249a16976918f6564b8830bc894c89659',
      created_at: '2024-07-18T08:56:00.000Z',
      last_modified: '2024-09-25T17:00:57.000Z',
      disabled: false,
      gated: 'manual',
      licenses: ['llama3.1'],
      likes: 8_490,
      trending_score: 41,
      downloads_30d: 3_433_388,
      downloads_all_time: 198_781_986,
      stored_bytes_all_revisions: 32_123_357_950,
      tags: recordModel.tags,
      languages: ['en', 'de', 'th'],
      arxiv_ids: ['2204.05149'],
      dois: ['10.57967/hf/0002'],
      unlisted_card_keys: [
        'extra_gated_prompt',
        'extra_gated_fields',
        'extra_gated_button_content',
      ],
      task: 'text-generation',
      library: 'transformers',
      parameter_count: 8_030_261_312,
      parameters_by_dtype: [
        { dtype: 'BF16', count: 8_030_261_248 },
        { dtype: 'I64', count: 64 },
      ],
      safetensors_bytes: 16_060_580_326,
      base_model_relation: 'finetune',
      base_models: ['meta-llama/Llama-3.1-8B'],
      training_datasets: ['example-org/instruction-pairs'],
      derived_model_counts: [
        { relation: 'adapter', count: 3_177 },
        { relation: 'merge', count: 106 },
        { relation: 'quantized', count: 1_026 },
        { relation: 'drafter', count: 0 },
        { relation: 'finetune', count: 3_325 },
      ],
      inference_providers: ['amazon-bedrock', 'coreweave', 'deepinfra'].map((provider) => ({
        provider,
        provider_model_id: 'meta-llama/llama-3.1-8b-instruct',
        task: 'conversational',
        status: 'live',
      })),
    });
  });

  it('gives the name and link of a license declared as other', () => {
    const record = modelRecord(recordModelLicenseOther);
    expect(record).toMatchObject({
      licenses: ['other'],
      license_name: 'minimax-h3-community-license-agreement',
      license_link: 'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE',
      library: 'diffusion-single-file',
      languages: [],
      training_datasets: [],
      unlisted_card_keys: [],
    });
    for (const absent of ['task', 'parameter_count', 'parameters_by_dtype', 'safetensors_bytes']) {
      expect(record).not.toHaveProperty(absent);
    }
  });

  it('gives empty lists and nothing else for a model the Hub says nothing about', () => {
    expect(modelRecord({})).toStrictEqual({
      repo_type: 'model',
      repo_id: 'a/b',
      hub_url: 'https://huggingface.co/a/b',
      licenses: [],
      tags: [],
      languages: [],
      arxiv_ids: [],
      dois: [],
      unlisted_card_keys: [],
      training_datasets: [],
    });
  });

  it('never takes the count of one GGUF file for the model', () => {
    // As the Hub answers for a 35B model whose repository also holds a LoRA adapter.
    const gguf = { total: 26_817_024, architecture: 'qwen4exp' };
    const record = modelRecord({ gguf });
    expect(record).not.toHaveProperty('parameter_count');
    expect(record.gguf?.file_parameter_count).toBe(26_817_024);
    expect(modelRecord({ gguf, safetensors: { total: 5 } }).parameter_count).toBe(5);
  });

  it('keeps the GGUF architecture, context length, and count, and drops the rest of the block', () => {
    expect(
      modelRecord({
        gguf: {
          total: 8_030_261_312,
          architecture: 'llama',
          context_length: 131_072,
          totalFileSize: 32_128_885_888,
          chat_template: '{{ messages }}',
        },
      }).gguf,
    ).toStrictEqual({
      architecture: 'llama',
      context_length: 131_072,
      file_parameter_count: 8_030_261_312,
    });
    expect(modelRecord({ gguf: { total: 7 } }).gguf).toStrictEqual({ file_parameter_count: 7 });
    expect(modelRecord({ gguf: { chat_template: '{{ messages }}' } })).not.toHaveProperty('gguf');
  });

  it.each([
    ['text', 'en', ['en']],
    ['a list', ['en', 'ja'], ['en', 'ja']],
    ['a list with an unquoted no, which YAML reads as false', ['en', false], ['en']],
    ['only an unquoted no', false, []],
    ['a list with null and a number', [null, 'en', 7], ['en']],
  ])('reads card languages given as %s', (_case, language, languages) => {
    expect(modelRecord({ cardData: { language } }).languages).toEqual(languages);
  });

  it('gives every inference provider in Hub order, whatever its status, with what the Hub says of it', () => {
    const task = 'text-to-image';
    expect(
      modelRecord({
        inferenceProviderMapping: {
          wavespeed: { status: 'live', providerId: 'w/lora', task, adapter: 'lora' },
          'fal-ai': { status: 'error', providerId: 'fal-ai/image', task, isModelAuthor: true },
          cohere: {},
        },
      }).inference_providers,
    ).toStrictEqual([
      {
        provider: 'wavespeed',
        provider_model_id: 'w/lora',
        task,
        status: 'live',
        adapter: 'lora',
      },
      { provider: 'fal-ai', provider_model_id: 'fal-ai/image', task, status: 'error' },
      { provider: 'cohere' },
    ]);
  });

  it.each<[string, string[], unknown, string[]]>([
    ['the card', ['ja', 'en', 'gguf'], ['ja', 'en'], ['ja', 'en']],
    ['the card, each once', ['en', 'fr'], ['en', 'fr', 'en'], ['en', 'fr']],
    ['a tag that names a language', ['language:ps', 'gguf'], undefined, ['ps']],
    ['both, when they differ', ['language:ps', 'en'], ['en'], ['en', 'ps']],
    ['both, when they agree', ['language:ps', 'ps', 'en'], ['ps', 'en'], ['ps', 'en']],
  ])('takes languages from %s', (_case, tags, language, languages) => {
    expect(modelRecord({ tags, cardData: { language } }).languages).toEqual(languages);
  });

  it('tells a model without inference providers from one the Hub says nothing about', () => {
    expect(modelRecord({ inferenceProviderMapping: {} }).inference_providers).toEqual([]);
    for (const mapping of [undefined, null, 'live', { cohere: null }]) {
      expect(modelRecord({ inferenceProviderMapping: mapping })).not.toHaveProperty(
        'inference_providers',
      );
    }
  });
});

describe('dataset records', () => {
  it('reads a dataset with a card', () => {
    const source: RecordSource = {
      repo_id: 'example-user/reading-questions',
      hub_url: 'https://huggingface.co/datasets/example-user/reading-questions',
    };
    expect(datasetRecord(recordDataset, source)).toStrictEqual({
      repo_type: 'dataset',
      repo_id: 'example-user/reading-questions',
      hub_url: 'https://huggingface.co/datasets/example-user/reading-questions',
      commit: '0000000000000000000000000000000000000041',
      created_at: '2022-03-02T23:29:22.000Z',
      last_modified: '2024-03-04T13:55:27.000Z',
      disabled: false,
      gated: 'no',
      licenses: ['cc-by-sa-4.0'],
      likes: 302,
      trending_score: 0,
      downloads_30d: 91_847,
      downloads_all_time: 34_886_484,
      stored_bytes_all_revisions: 17_738_055,
      tags: recordDataset.tags,
      languages: ['en'],
      arxiv_ids: ['1806.03822', '1606.05250'],
      dois: [],
      unlisted_card_keys: ['paperswithcode_id', 'dataset_info', 'configs'],
      pretty_name: 'Reading Questions 2.0',
      description:
        'Dataset Card for Reading Questions 2.0 Dataset Summary A reading comprehension dataset, consisting of questions posed by crowdworkers on a set of Wikipedia articles.',
      tasks: ['question-answering'],
      subtasks: ['open-domain-qa', 'extractive-qa'],
      modalities: ['text'],
      formats: ['parquet'],
      size_category: '100K<n<1M',
      main_branch_bytes: 17_730_583,
    });
  });

  it('reads a dataset without a card', () => {
    expect(datasetRecord(recordDatasetNoCard)).toStrictEqual({
      repo_type: 'dataset',
      repo_id: 'a/b',
      hub_url: 'https://huggingface.co/a/b',
      commit: '0000000000000000000000000000000000000042',
      created_at: '2026-11-11T08:21:30.000Z',
      last_modified: '2026-11-11T08:42:55.000Z',
      disabled: false,
      gated: 'no',
      licenses: [],
      likes: 6,
      trending_score: 1,
      downloads_30d: 3_820_976,
      downloads_all_time: 6_515_550,
      stored_bytes_all_revisions: 2_481_933_836,
      tags: ['region:us'],
      languages: [],
      arxiv_ids: [],
      dois: [],
      unlisted_card_keys: [],
      tasks: [],
      subtasks: [],
      modalities: [],
      formats: [],
      main_branch_bytes: 2_481_936_515,
    });
  });

  it('takes languages from the tags, else from the card', () => {
    const cardData = { language: ['fr'] };
    expect(datasetRecord({ tags: ['language:en'], cardData }).languages).toEqual(['en']);
    expect(datasetRecord({ tags: ['region:us'], cardData }).languages).toEqual(['fr']);
  });
});

describe('Space records', () => {
  it.each(['', '  \t', 2, {}])('ignores an unusable runtime revision %j on both reads', (sha) => {
    const space = { runtime: { stage: 'RUNNING', sha } };
    expect(spaceRow(space).runtime_stage).toBe('RUNNING');
    expect(spaceRecord(space)).not.toHaveProperty('runtime_commit');
  });

  it('keeps the main commit and a reported zero separate from the runtime and search rows', () => {
    const space = { sha: 'main-sha', usedStorage: 0, runtime: { stage: 'PAUSED', sha: 'old' } };
    expect(spaceRecord(space)).toMatchObject({ commit: 'main-sha', stored_bytes_all_revisions: 0 });
    expect(spaceRow(space)).not.toHaveProperty('runtime_commit');
    expect(spaceRecord({ usedStorage: null })).not.toHaveProperty('stored_bytes_all_revisions');
  });

  it('retains the revision reported even while paused and never infers one', () => {
    const runtime = { stage: 'PAUSED', sha: '6a8efeb11a3aa772398a545f04b8eed84adf445a' };
    expect(spaceRecord({ runtime })).toMatchObject({
      runtime_stage: 'PAUSED',
      runtime_commit: '6a8efeb11a3aa772398a545f04b8eed84adf445a',
    });
    expect(spaceRecord({ runtime })).not.toHaveProperty('commit');
    const missing = spaceRecord({ sha: 'head', runtime: { sha: null } });
    expect(missing).not.toHaveProperty('runtime_commit');
  });

  it('reads a running Space', () => {
    const source: RecordSource = {
      repo_id: 'example-user/speech-demo',
      hub_url: 'https://huggingface.co/spaces/example-user/speech-demo',
    };
    expect(spaceRecord(recordSpace, source)).toStrictEqual({
      repo_type: 'space',
      repo_id: 'example-user/speech-demo',
      hub_url: 'https://huggingface.co/spaces/example-user/speech-demo',
      commit: '0000000000000000000000000000000000000051',
      created_at: '2024-11-02T08:32:25.000Z',
      last_modified: '2025-04-09T20:21:52.000Z',
      disabled: false,
      licenses: ['apache-2.0'],
      likes: 3_609,
      trending_score: 5,
      stored_bytes_all_revisions: 5_453_930,
      tags: ['gradio', 'mcp-server', 'region:us'],
      arxiv_ids: [],
      dois: [],
      unlisted_card_keys: ['emoji', 'colorFrom', 'colorTo', 'pinned', 'disable_embedding'],
      title: 'Speech Demo',
      short_description: 'Upgraded to v1.0!',
      sdk: 'gradio',
      runtime_stage: 'RUNNING',
      runtime_commit: '0000000000000000000000000000000000000051',
      sdk_version: '5.24.0',
      app_file: 'app.py',
      // The hardware asked for, not the hardware it runs on now.
      hardware: 'zero-a10g',
      sleep_after_seconds: 172_800,
      replicas_requested: 1,
      app_url: 'https://example-user-speech-demo.hf.space',
      models: ['example-user/speech-82M'],
      datasets: [],
    });
  });

  it('takes the first of several domains as the app address', () => {
    expect(spaceRecord(searchSpaces[0] ?? {}).app_url).toBe(
      'https://example-user-space-generator.hf.space',
    );
  });

  it('has no address or hardware for a static Space', () => {
    const record = spaceRecord(searchSpaces[1] ?? {});
    expect(record).not.toHaveProperty('app_url');
    expect(record).not.toHaveProperty('hardware');
  });

  it('gives the requested hardware of a paused Space', () => {
    expect(spaceRecord(searchSpaces[2] ?? {}).hardware).toBe('cpu-upgrade');
  });

  it('has no address when the domain list is empty', () => {
    expect(spaceRecord({ runtime: { stage: 'RUNNING', domains: [] } })).not.toHaveProperty(
      'app_url',
    );
  });

  it('gives the fields of a Space only', () => {
    const record = spaceRecord({ gated: false, downloads: 5 });
    for (const absent of ['gated', 'downloads_30d', 'languages', 'tasks', 'training_datasets']) {
      expect(record).not.toHaveProperty(absent);
    }
  });

  it.each(['CONFIG_ERROR', 'RUNTIME_ERROR', 'BUILD_ERROR', 'PAUSED', 'RUNNING', undefined])(
    'keeps runtime_error regardless of runtime_stage (%j)',
    (stage) => {
      const record = spaceRecord({
        sdk: 'static',
        runtime: { stage, errorMessage: 'Flagged as abusive' },
      });
      expect(record.runtime_error).toBe('Flagged as abusive');
      expect(
        spaceRow({ runtime: { stage, errorMessage: 'Flagged as abusive' } }),
      ).not.toHaveProperty('runtime_error');
    },
  );

  it.each<[string, string, string]>([
    [
      'CSI SGR bold and reset',
      'Weights only load failed, \u001b[1mdo those steps only if you trust the source\u001b[0m.\n',
      'Weights only load failed, do those steps only if you trust the source.\n',
    ],
    [
      'CSI cursor-up and bare CR from tqdm',
      'Exit code: 1.\n\rfile: 0%\u001b[A\rfile: 100%\r\nImportError\r',
      'Exit code: 1.\n\nfile: 0%\nfile: 100%\nImportError\n',
    ],
    ['CSI private mode and 8-bit CSI', '\u001b[?25l\u009b31mfailed\u009b0m\u001b[?25h', 'failed'],
    [
      'OSC BEL title with spaces and OSC ST hyperlink',
      '\u001b]0;build log\u0007See \u001b]8;;https://example.com\u001b\\docs\u001b]8;;\u001b\\.',
      'See docs.',
    ],
    [
      'DCS, nF charset, and 2-byte ESC sequences',
      '\u001bP1$r\u001b\\\u001b(B\u001bMclean',
      'clean',
    ],
    ['unclosed CSI opener', 'before\u001b[123', 'before'],
    ['unclosed OSC opener', 'before\u001b]0;unclosed', 'before'],
    ['nested VT openers before text', '\u001b[\u001b[1mhi\u001b[0m', 'hi'],
  ])(
    'strips VT escapes and normalizes line endings in runtime_error: %s',
    (_case, raw, expected) => {
      const record = spaceRecord({ runtime: { stage: 'RUNTIME_ERROR', errorMessage: raw } });
      expect(record.runtime_error).toBe(expected);
      expect(record.runtime_error).not.toContain('\u001b');
      expect(record.runtime_error).not.toContain('\r');
    },
  );

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['null', null],
    ['empty string', ''],
    ['whitespace only', '  \r\n\t \r '],
    ['ANSI only', '\u001b[1m\u001b[0m'],
    ['ANSI around whitespace', '\u001b[31m \r\n\t \u001b[0m'],
    ['unclosed OSC only', '\u001b]0;unclosed'],
    ['malformed non-string', 42],
  ])('omits runtime_error when errorMessage is %s', (_case, errorMessage) => {
    expect(spaceRecord({ runtime: { stage: 'RUNTIME_ERROR', errorMessage } })).not.toHaveProperty(
      'runtime_error',
    );
  });

  it('maps Space volumes without configuredByUserId and keeps search rows unchanged', () => {
    const runtime = {
      stage: 'RUNNING',
      volumes: [
        {
          type: 'bucket',
          source: 'example-org/space-storage',
          mountPath: '/data',
          readOnly: false,
          configuredByUserId: '624bebf604abc7ebb01789af',
        },
        {
          type: 'bucket',
          source: 'example-org/core-bucket',
          mountPath: '/app/core',
          readOnly: true,
          configuredByUserId: '69fef44dc1ba6482e331bb53',
        },
        {
          type: 'model',
          source: 'example-org/weights',
          mountPath: '/weights',
          revision: 'v2.0',
        },
        {
          type: 'dataset',
          source: 'example-org/corpus',
          mountPath: '/corpus',
          readOnly: 'invalid',
          revision: '  ',
        },
      ],
    };
    const record = spaceRecord({ runtime });
    expect(record.volumes).toStrictEqual([
      {
        type: 'bucket',
        source: 'example-org/space-storage',
        mount_path: '/data',
        read_only: false,
      },
      {
        type: 'bucket',
        source: 'example-org/core-bucket',
        mount_path: '/app/core',
        read_only: true,
      },
      {
        type: 'model',
        source: 'example-org/weights',
        mount_path: '/weights',
        revision: 'v2.0',
      },
      {
        type: 'dataset',
        source: 'example-org/corpus',
        mount_path: '/corpus',
      },
    ]);
    expect(JSON.stringify(record)).not.toContain('configuredByUserId');
    expect(spaceRow({ runtime })).not.toHaveProperty('volumes');
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['null', null],
    ['empty list', []],
    ['non-array', 'bucket'],
    ['only malformed entries', [null, { type: '', source: 'a/b', mountPath: '/data' }]],
  ])('omits volumes when runtime.volumes is %s', (_case, volumes) => {
    expect(spaceRecord({ runtime: { stage: 'RUNNING', volumes } })).not.toHaveProperty('volumes');
    expect(spaceRow({ runtime: { stage: 'RUNNING', volumes } }).runtime_stage).toBe('RUNNING');
  });

  it.each<[string, (n: number) => string]>([
    ['unclosed CSI openers', (n) => `x${'\u001b['.repeat(n)}`],
    ['unclosed CSI parameters', (n) => `x\u001b[${'1;'.repeat(n)}`],
    ['repeated OSC prefixes', (n) => `x${'\u001b]0;a'.repeat(n)}`],
    ['nested VT openers', (n) => `x${'\u001b[\u001b]0;a\u001bP'.repeat(n)}`],
    ['line breaks with spaces', (n) => `${'  \r\n'.repeat(n)}x`],
    ['long section prefix before newline', (n) => `${'§1 x'.repeat(n)}\ny`],
  ])('sanitizes runtime_error in linear time: %s', { timeout: 0 }, (_case, build) => {
    const cpuMs = (size: number) => {
      const errorMessage = build(size);
      const runs: number[] = [];
      for (let run = 0; run < 5; run += 1) {
        const before = process.threadCpuUsage();
        const record = spaceRecord({ runtime: { stage: 'RUNTIME_ERROR', errorMessage } });
        const { system, user } = process.threadCpuUsage(before);
        expect(record.runtime_error).toBeDefined();
        expect(record.runtime_error).not.toContain('\u001b');
        expect(record.runtime_error).not.toContain('\r');
        runs.push((system + user) / 1_000);
      }
      return Math.min(...runs);
    };
    const first = cpuMs(5_000);
    let last = first;
    for (let size = 10_000; size <= 320_000; size *= 2) last = cpuMs(size);
    expect(last / Math.max(first, 0.1)).toBeLessThan(256);
  });
});

describe('unlisted_card_keys', () => {
  it('names a key whose value the record leaves out because it is not text', () => {
    const keysOf = (record: { unlisted_card_keys: string[] }) => record.unlisted_card_keys;
    expect({
      license_link: keysOf(modelRecord({ cardData: { license_link: ['LICENSE', 'NOTICE'] } })),
      pretty_name: keysOf(datasetRecord({ cardData: { pretty_name: 2048 } })),
      title: keysOf(spaceRecord({ cardData: { title: 2048 } })),
    }).toEqual({
      license_link: ['license_link'],
      pretty_name: ['pretty_name'],
      title: ['title'],
    });
  });

  it('names keys that match a built-in property, and reads no value from one', () => {
    const cardData = JSON.parse(
      '{"constructor": "x", "toString": "y", "__proto__": {"license": "z"}}',
    );
    const record = spaceRecord({ cardData });
    expect(record.unlisted_card_keys).toEqual(['constructor', 'toString', '__proto__']);
    expect(record.licenses).toEqual([]);
  });

  it('leaves out a key whose value is a field or a tag of the record, whatever its type', () => {
    const cardData = { base_model: 'a/base', task_categories: ['robotics'], app_file: 'app.py' };
    const model = modelRecord({ cardData, tags: ['base_model:a/base'] });
    const dataset = datasetRecord({ cardData, tags: ['task_categories:robotics'] });
    expect(model.unlisted_card_keys).toEqual(['task_categories', 'app_file']);
    expect(dataset.unlisted_card_keys).toEqual(['base_model', 'app_file']);
    expect(spaceRecord({ cardData }).unlisted_card_keys).toEqual(['base_model', 'task_categories']);
  });

  it('leaves out a key whose numbers and booleans are tags, as the Hub writes them', () => {
    const cardData = { language: [2048, true], datasets: [1.5] };
    expect(modelRecord({ cardData, tags: ['2048', 'true'] }).unlisted_card_keys).toEqual([
      'datasets',
    ]);
  });

  it.each<[string, unknown]>([
    ['an object', { ja: true }],
    ['an object with a toString of its own', [{ toString: 1 }]],
    ['a list inside a list', ['en', ['ja']]],
    ['a null in a list', ['en', null]],
    ['a very deeply nested list', JSON.parse('['.repeat(50_000) + ']'.repeat(50_000))],
  ])('names a key that holds %s, whatever the tags are', (_case, language) => {
    const tags = ['en', 'ja', 'null', '', '[object Object]', 'license:mit'];
    const record = modelRecord({ cardData: { language, license: 'mit' }, tags });
    expect(record.unlisted_card_keys).toEqual(['language']);
    expect(record.licenses).toEqual(['mit']);
  });

  it('checks a long list of numbers against a long list of tags within the time limit', () => {
    const language = Array.from({ length: 40_000 }, (_, index) => index);
    const tags = language.map(String).reverse();
    expect(modelRecord({ cardData: { language }, tags }).unlisted_card_keys).toEqual([]);
  });
});

describe('newer_version', () => {
  const source: RecordSource = {
    ...SOURCE,
    repo_id: 'example-org/current-name',
    requested_id: 'example-org/former-name',
  };
  const read = (new_version: unknown) => {
    const record = modelRecord({ cardData: { new_version, quantized_by: 'x' } }, source);
    return { newer: record.newer_version, unlisted: record.unlisted_card_keys };
  };

  it.each([
    ['an ID', 'mistralai/Mistral-7B-Instruct-v0.3', 'mistralai/Mistral-7B-Instruct-v0.3'],
    ['an ID with spaces around it', ' example-org/next_1.5 \n', 'example-org/next_1.5'],
    ['a two-letter account', 'KB/next', 'KB/next'],
    ['an address', 'https://huggingface.co/example-org/next', 'example-org/next'],
    ['an address without a scheme', 'hf.co/example-org/next/', 'example-org/next'],
    ['a longer name than its own', 'example-org/current-name-2', 'example-org/current-name-2'],
  ])('is %s, which leaves the key out of the unlisted ones', (_case, value, id) => {
    expect(read(value)).toEqual({ newer: id, unlisted: ['quantized_by'] });
  });

  it.each<[string, unknown]>([
    ['its own ID', 'example-org/current-name'],
    ['its own ID in another case', 'Example-Org/CURRENT-name'],
    ['its own address', 'https://huggingface.co/example-org/current-name'],
    ['the ID that was asked for', 'example-org/former-name'],
    ['the ID that was asked for, in another case', 'EXAMPLE-ORG/Former-Name'],
    ['a list', ['example-org/next']],
    ['a number', 2],
    ['an object', { id: 'example-org/next' }],
    ['prose', 'See example-org/next instead'],
    ['a word', 'soon'],
    ['not applicable', 'N/A'],
    ['the address of an account', 'https://huggingface.co/example-org'],
    ['the address of a dataset', 'https://huggingface.co/datasets/example-org/next'],
    ['the address of another site', 'https://github.com/example-org/next'],
    ['the address of another site, without a scheme', 'example.com/next'],
    ['blank', ' '],
    ['very long', `example-org/${'a'.repeat(100_000)}`],
  ])('is absent, and the key unlisted, when the card gives %s', (_case, value) => {
    expect(read(value)).toEqual({ newer: undefined, unlisted: ['new_version', 'quantized_by'] });
  });

  it('is absent, and the key not unlisted, when the card gives null', () => {
    expect(read(null)).toEqual({ newer: undefined, unlisted: ['quantized_by'] });
  });

  it('is absent from a dataset and a Space, which list the key', () => {
    const cardData = { new_version: 'example-org/next' };
    for (const record of [datasetRecord({ cardData }), spaceRecord({ cardData })]) {
      expect(record).not.toHaveProperty('newer_version');
      expect(record.unlisted_card_keys).toEqual(['new_version']);
    }
  });
});

describe('toStringList', () => {
  it.each([
    ['text', 'mit', ['mit']],
    ['a list', ['mit', 'other'], ['mit', 'other']],
    ['a list with elements that are not text', ['mit', false, 7, null, { a: 1 }, ['x']], ['mit']],
    ['false', false, []],
    ['a number', 7, []],
    ['null', null, []],
    ['nothing', undefined, []],
    ['an object', { mit: true }, []],
    ['an empty list', [], []],
  ])('reads %s', (_case, value, expected) => {
    expect(toStringList(value)).toEqual(expected);
  });
});

describe('dropUndefined', () => {
  it('drops only keys that hold undefined', () => {
    const value = { a: undefined, b: null, c: 0, d: false, e: '', f: [] };
    expect(dropUndefined(value)).toStrictEqual({ b: null, c: 0, d: false, e: '', f: [] });
  });
});

describe('toSecurityScan', () => {
  const read = (scan: unknown) => toSecurityScan(SecurityScanSchema.parse(scan));

  it('lists flagged files with the level the Hub gives', () => {
    expect(read(scanFlagged)).toStrictEqual({
      scan_complete: true,
      flagged_files: [{ path: 'pytorch_model.bin', level: 'unsafe' }],
    });
  });

  it('keeps an unfinished scan apart from a clean one', () => {
    expect(read({ scansDone: false, filesWithIssues: [] })).toStrictEqual({
      scan_complete: false,
      flagged_files: [],
    });
  });
});

describe('toTreeEntry', () => {
  it('reads files and folders, with a hash on LFS files and no size on folders', () => {
    expect(TreeSchema.parse(tree).map(toTreeEntry)).toStrictEqual([
      {
        path: 'scheduler',
        type: 'directory',
        git_oid: '9a635822cf47a3cf04833cac06ce98d74dd2fd77',
      },
      { path: 'unet', type: 'directory', git_oid: '01270685183a62296c9b774b4155895a27084ec2' },
      {
        path: '.gitattributes',
        type: 'file',
        size_bytes: 1_562,
        git_oid: '7691f136a2661ab8fa1e9396a024016ae8aa4799',
      },
      {
        path: 'LICENSE.md',
        type: 'file',
        size_bytes: 14_109,
        git_oid: 'af7e355e31c0d976933aa0d06759611151ad8c39',
      },
      {
        path: 'pipeline.png',
        type: 'file',
        size_bytes: 80_188,
        git_oid: '6b1b855d1990dae016602a5855581b4c23cee376',
      },
      {
        path: 'unet/diffusion_model.safetensors',
        type: 'file',
        size_bytes: 6_938_078_334,
        sha256: '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
        git_oid: 'a4e26e69370f72c43e5b5f53879919c86bcd6822',
      },
    ]);
  });

  it('leaves out the hash the Hub masks with asterisks on a gated repository, not the object ID', () => {
    const masked = TreeSchema.parse([
      {
        type: 'file',
        oid: 'c7ba9b6b0b1fbd8a1b8b1f4c0b2f3a1d6e5f4a3b',
        size: 4_976_698_672,
        path: 'model-00001-of-00004.safetensors',
        lfs: { oid: '*'.repeat(64), size: 4_976_698_672, pointerSize: 135 },
      },
    ]);
    expect(masked.map(toTreeEntry)).toStrictEqual([
      {
        path: 'model-00001-of-00004.safetensors',
        type: 'file',
        size_bytes: 4_976_698_672,
        git_oid: 'c7ba9b6b0b1fbd8a1b8b1f4c0b2f3a1d6e5f4a3b',
      },
    ]);
  });

  it('reads the last commit of each entry', () => {
    expect(TreeSchema.parse(treeLastCommits).map(toTreeEntry)).toStrictEqual([
      {
        path: 'original',
        type: 'directory',
        git_oid: '5ee7f18fc68fbf6098efcaea6871c72a8c223708',
        last_commit: {
          commit: 'a188f8abd1fd5ee2e60fc5a812a8655217c84133',
          title: 'Upload original/tokenizer.model with huggingface_hub',
          date: '2024-07-22T08:08:00.000Z',
        },
      },
      {
        path: 'README.md',
        type: 'file',
        size_bytes: 21_196,
        git_oid: '0bbe30273338d7e19f779c1343808e32617e64d1',
        last_commit: {
          commit: '41f01f3fe87f28c78e2fbf8b568835947dd65ed9',
          title: 'Update README.md (#18)',
          date: '2024-10-04T14:51:11.000Z',
        },
      },
      {
        path: 'model.safetensors',
        type: 'file',
        size_bytes: 1_617_824_864,
        sha256: '542566a422ae4f3fd23f1ba11add198fca01bbf82e66e6a2857b3f608b1eb9d1',
        git_oid: 'd31c58c2bcd43b726463567df91f9a2b0581dd8e',
        last_commit: {
          commit: '57d207fdeb9f44fffde0a0fd30f2cd792df93de5',
          title: 'Upload WhisperForConditionalGeneration',
          date: '2024-10-01T08:00:34.000Z',
        },
      },
    ]);
  });

  it('keeps the size of an empty file, and leaves out a size and an object ID the Hub does not send', () => {
    const [empty, unknown] = TreeSchema.parse([
      { type: 'file', path: 'empty', size: 0 },
      { type: 'file', path: 'unknown' },
    ]).map(toTreeEntry);
    expect(empty).toStrictEqual({ path: 'empty', type: 'file', size_bytes: 0 });
    expect(unknown).toStrictEqual({ path: 'unknown', type: 'file' });
  });
});

describe('toRefRows', () => {
  const read = (value: unknown) => toRefRows(RefsSchema.parse(value));

  it('gives branches, then tags, then conversions, each in Hub order, and no pull requests', () => {
    expect(read(refs)).toStrictEqual([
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
    ]);
  });

  it('gives nothing for a repository without refs', () => {
    expect(read({})).toEqual([]);
    expect(read({ branches: [], tags: null, converts: [] })).toEqual([]);
  });
});
