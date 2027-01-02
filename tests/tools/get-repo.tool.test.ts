/**
 * @fileoverview Tests for hfhub_get_repo, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/get-repo.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import recordDataset from '../fixtures/huggingface-hub/record-dataset.json' with { type: 'json' };
import recordNoCard from '../fixtures/huggingface-hub/record-dataset-no-card.json' with {
  type: 'json',
};
import recordModel from '../fixtures/huggingface-hub/record-model.json' with { type: 'json' };
import recordGguf from '../fixtures/huggingface-hub/record-model-gguf.json' with { type: 'json' };
import recordOtherLicense from '../fixtures/huggingface-hub/record-model-license-other.json' with {
  type: 'json',
};
import recordSpace from '../fixtures/huggingface-hub/record-space.json' with { type: 'json' };
import scanFlagged from '../fixtures/huggingface-hub/scan-flagged.json' with { type: 'json' };
import spaceHardware from '../fixtures/huggingface-hub/space-hardware.json' with { type: 'json' };
import { type ShownScores, shownScores, takeScores } from '../helpers/evaluation-content.js';
import { shownExtras, takeExtras } from '../helpers/record-extras.js';
import {
  type Answer,
  advertisedInput,
  callTool,
  type Data,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  quotaSpent,
  readMarkdown,
  type ShownFields,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const REPO = 'example-org/example';
const PATH = `/api/models/${REPO}`;
const ARGS = { repo_type: 'model', repo_id: REPO };

const hub = useHub();
const { getRepo } = await hub.load(() => import('@/mcp-server/tools/definitions/get-repo.tool.js'));

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_repo_id:
    'Pass repo_id as namespace/name, exactly as hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces returns it, with the matching repo_type.',
  repo_not_found:
    'Check repo_type and the spelling, or find the repository with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces. Private repositories are never returned.',
  repo_disabled:
    'Hugging Face has disabled this repository. Choose another with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_get_repo again with the same arguments.',
} as const;

const failureOf = (reason: keyof typeof RECOVERY, code: number) => ({
  code,
  reason,
  recovery: RECOVERY[reason],
});

/** Notices, word for word from docs/design.md. */
const NO_LICENSE =
  'The author declared no license. The README may state terms in prose: read it with hfhub_read_card.';
const OTHER_LICENSE =
  'The license is "other": the terms are the author\'s own. See license_name and license_link, and read a license file in this repository with hfhub_read_file.';
const GATED =
  'This repository is gated. Its metadata, README, and file list are readable here; its other files and its branches and tags are not, and need approval on huggingface.co.';
const SCAN_FAILED = 'The security scan could not be read. Call hfhub_get_repo again to retry.';
const newerVersion = (id: string) =>
  `The author names ${id} as a newer version of this model. To see whether another follows it, call hfhub_get_repo with that ID.`;

/** The label of each output field, under the group of `content[]` that shows it. */
const GROUPS: Record<string, Record<string, string>> = {
  top: {
    repo_type: 'Type',
    requested_id: 'Requested as',
    commit: 'Commit',
    hub_url: 'Hub page',
    title: 'Title',
    short_description: 'Summary',
    pretty_name: 'Name',
  },
  'License and access': {
    licenses: 'License',
    license_name: 'License name',
    license_link: 'License link',
    gated: 'Gated',
    disabled: 'Disabled',
  },
  'Size and use': {
    parameter_count: 'Parameters',
    parameters_by_dtype: 'Parameters by dtype',
    safetensors_bytes: 'Safetensors size',
    gguf_file_parameter_count: 'Parameters in one GGUF file',
    size_category: 'Rows',
    main_branch_bytes: 'Main branch size',
    stored_bytes_all_revisions: 'Hub-reported storage',
    downloads_30d: 'Downloads (30 days)',
    downloads_all_time: 'Downloads (all time)',
    likes: 'Likes',
    trending_score: 'Trending score',
    created_at: 'Created',
    last_modified: 'Modified',
  },
  'Lineage and structure': {
    task: 'Task',
    library: 'Primary library',
    gguf_architecture: 'GGUF architecture',
    gguf_context_length: 'GGUF context length',
    tasks: 'Tasks',
    subtasks: 'Subtasks',
    modalities: 'Modalities',
    formats: 'Formats',
    sdk: 'Configured SDK',
    sdk_version: 'SDK version',
    app_file: 'Entry file',
    runtime_stage: 'State',
    runtime_commit: 'Runtime commit',
    hardware: 'Hardware',
    app_url: 'App',
    base_model_relation: 'Base model relation',
    base_models: 'Base models',
    newer_version: 'Newer version',
    training_datasets: 'Training datasets',
    derived_model_counts: 'Derived models',
    models: 'Models',
    models_count: 'Models in all',
    models_declared_count: 'Models on the card',
    models_may_be_cut: 'Model list may be cut',
    datasets: 'Datasets',
    datasets_count: 'Datasets in all',
    datasets_declared_count: 'Datasets on the card',
    datasets_may_be_cut: 'Dataset list may be cut',
    languages: 'Languages',
    languages_count: 'Languages in all',
    arxiv_ids: 'arXiv IDs',
    dois: 'DOIs',
  },
  Tags: { tags: 'Tags', unlisted_card_keys: 'Card keys not shown' },
};

interface ShownRecord {
  description?: string | undefined;
  /** The hardware of a Space and the structure of a dataset. */
  extras: Record<string, ShownScores>;
  /** Fields under each heading, those above the first one as `top`. */
  groups: Record<string, ShownFields>;
  notice?: string | undefined;
  providers?: { fields: ShownFields; entries: ShownFields[] } | undefined;
  repo_id: string;
  runtime_error?: string | undefined;
  scan?: { fields: ShownFields; files: ShownFields[] } | undefined;
  scores: Record<string, ShownScores>;
  volumes?: { fields: ShownFields; entries: ShownFields[] } | undefined;
}

/** The label of each field of an inference provider. */
const PROVIDER_LABELS = {
  provider: 'Provider',
  status: 'Status',
  task: 'Task',
  provider_model_id: 'Provider model ID',
  adapter: 'Adapter',
};

/** The label of each field of a Space volume. */
const VOLUME_LABELS = {
  type: 'Type',
  source: 'Source',
  mount_path: 'Mount path',
  read_only: 'Read-only',
  revision: 'Revision',
};

/** What `content[]` must show for a record: every field it has, and no other. */
function shown(data: Data<typeof getRepo>): ShownRecord {
  const {
    config_details,
    dataset_structure,
    description,
    evaluation_results,
    gguf,
    hardware_details,
    inference_providers,
    leaderboard,
    notice,
    replicas_requested,
    repo_id,
    runtime_error,
    security_scan,
    sleep_after_seconds,
    volumes,
    ...rest
  } = data;
  const { derived_model_counts, license_link, parameters_by_dtype, stored_bytes_all_revisions } =
    rest;
  const flat: Record<string, unknown> = {
    ...rest,
    ...(gguf && {
      ...('architecture' in gguf && { gguf_architecture: gguf.architecture }),
      ...('context_length' in gguf && { gguf_context_length: gguf.context_length }),
      ...('file_parameter_count' in gguf && {
        gguf_file_parameter_count: gguf.file_parameter_count,
      }),
    }),
    ...(parameters_by_dtype && {
      parameters_by_dtype: parameters_by_dtype.map(({ count, dtype }) => `${dtype} ${count}`),
    }),
    ...(derived_model_counts && {
      derived_model_counts: derived_model_counts.map(
        ({ count, relation }) => `${relation} ${count}`,
      ),
    }),
    ...(stored_bytes_all_revisions !== undefined && {
      stored_bytes_all_revisions: `${stored_bytes_all_revisions} bytes`,
    }),
    // Only a web address is a link; anything else is text.
    ...(license_link &&
      !license_link.startsWith('https://') && { license_link: `license (${license_link})` }),
  };
  const groups: Record<string, ShownFields> = {};
  for (const [title, labels] of Object.entries(GROUPS)) {
    const fields = Object.entries(flat).filter(([key]) => key in labels);
    for (const [key] of fields) delete flat[key];
    if (fields.length > 0) groups[title] = shownAs(Object.fromEntries(fields), labels);
  }
  expect(Object.keys(flat), 'output fields without a label').toEqual([]);
  return {
    description,
    extras: shownExtras({
      config_details,
      dataset_structure,
      hardware_details,
      replicas_requested,
      sleep_after_seconds,
    }),
    groups,
    notice,
    providers: inference_providers && {
      fields: { Providers: String(inference_providers.length) },
      entries: inference_providers.map((entry) => shownAs(entry, PROVIDER_LABELS)),
    },
    repo_id,
    runtime_error,
    scan: security_scan && {
      fields: {
        'Scan complete': String(security_scan.scan_complete),
        'Flagged files': String(security_scan.flagged_files.length),
      },
      files: security_scan.flagged_files.map(({ level, path }) => ({ Path: path, Level: level })),
    },
    scores: shownScores({ evaluation_results, leaderboard }),
    volumes: volumes && {
      fields: { Volumes: String(volumes.length) },
      entries: volumes.map((entry) => shownAs(entry, VOLUME_LABELS)),
    },
  };
}

/** Reads the `content[]` of a record. */
function readContent([result = '', trailer = '']: readonly string[]): ShownRecord {
  const { extras, rest: others } = takeExtras(readMarkdown(result));
  const { rest, scores } = takeScores(others);
  const [title, ...lines] = rest;
  if (title?.kind !== 'heading') throw new Error('content[] does not open with the ID.');
  const record: ShownRecord = { repo_id: title.text, extras, groups: {}, scores };
  let current: ShownFields = {};
  let items: ShownFields[] | undefined;
  let heading = 'top';
  record.groups.top = current;
  for (const { fields, kind, text } of lines) {
    if (kind === 'heading') {
      heading = text;
      current = {};
      items = undefined;
      if (text === 'Security scan') {
        record.scan = { fields: current, files: [] };
        items = record.scan.files;
      } else if (text === 'Inference providers') {
        record.providers = { fields: current, entries: [] };
        items = record.providers.entries;
      } else if (text === 'Volumes') {
        record.volumes = { fields: current, entries: [] };
        items = record.volumes.entries;
      } else if (text !== 'Runtime error') {
        record.groups[text] = current;
      }
    } else if (kind === 'fence') {
      if (heading !== 'Runtime error' || record.runtime_error !== undefined) {
        throw new Error(`Unexpected fenced block under ${heading}.`);
      }
      record.runtime_error = text;
    } else if (kind === 'item') {
      if (!items) throw new Error(`Unexpected list item under ${heading}.`);
      items.push(fields);
    } else if (Object.keys(fields).length > 0) {
      Object.assign(current, fields);
    } else {
      record.description = text;
    }
  }
  const quoted = trailer.match(/^> .*$/gm);
  if (quoted) record.notice = quoted.map((line) => line.slice(2)).join('\n');
  return record;
}

/** Reads a repository, and checks that both surfaces hold the same values. */
async function read(args: Record<string, unknown> = ARGS) {
  const { blocks, data } = await callTool(getRepo, args);
  const content = readContent(blocks);
  expect(content).toEqual(shown(data));
  return { blocks, content, data };
}

/** Reads the record of one repository, given the Hub's answer. */
async function readRecord(record: object, repo_type = 'model') {
  hub.answer(`/api/${repo_type}s/${REPO}`, json(record));
  hub.answerHardwareList(spaceHardware);
  return await read({ repo_type, repo_id: REPO });
}

const movedTo = (location: string) => new Response(null, { status: 307, headers: { location } });
const paths = () => hub.requests().map(({ pathname }) => pathname);

afterEach(() => {
  vi.useRealTimers();
});

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(getRepo).toMatchObject({
      name: 'hfhub_get_repo',
      title: 'Get Hub repository',
      description:
        "Read one public model, dataset, or Space on the Hugging Face Hub: declared license and its link, main branch commit, Hub-reported storage, likes, papers, and tags. Models and datasets add gating, downloads, and languages. Models also add task, primary library, parameter counts, base models, a newer version the author names, training datasets, counts of derived models, and the hosted APIs that serve the model. Datasets also add tasks, row-count bucket, modalities, and formats. Spaces add configured SDK and version, entry file, runtime state, runtime error, reported commit, mounted volumes, app URL, linked models and datasets, and hardware with its specifications, price, and sleep time. Set security_scan to true to include files the Hub's malware and pickle scanners flagged, and evaluation_results to true for the benchmark scores of a model or the leaderboard of a benchmark dataset. For a dataset, set dataset_structure to true for its configurations, splits, and row counts, and config to one configuration for its columns and their types; both come from the Hub's dataset viewer. Languages, linked models, linked datasets, columns, and class labels can run to hundreds, so each shows its first 50 values unless full_lists is true. An old or re-cased ID resolves to the current one. Read the README with hfhub_read_card, a license or configuration file with hfhub_read_file, and list files with hfhub_list_files.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(getRepo.errors?.map((entry) => [entry.reason, entry.recovery]) ?? []),
    ).toEqual(RECOVERY);
  });

  it('advertises its inputs', () => {
    const { properties, ...root } = advertisedInput(getRepo);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      required: ['repo_type', 'repo_id'],
      additionalProperties: false,
    });
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      repo_type: described({ type: 'string', enum: ['model', 'dataset', 'space'] }),
      repo_id: described({ type: 'string' }),
      full_lists: described({ type: 'boolean', default: false }),
      security_scan: described({ type: 'boolean', default: false }),
      evaluation_results: described({ type: 'boolean', default: false }),
      evaluation_limit: described({ type: 'integer', minimum: 1, default: 25 }),
      evaluation_offset: described({ type: 'integer', minimum: 0, default: 0 }),
      leaderboard_task: described({ type: 'string', maxLength: 200 }),
      dataset_structure: described({ type: 'boolean', default: false }),
      config: described({ type: 'string', maxLength: 200 }),
      config_limit: described({ type: 'integer', minimum: 1, default: 25 }),
      config_offset: described({ type: 'integer', minimum: 0, default: 0 }),
    });
  });
});

describe('request', () => {
  const SHARED = [
    'private',
    'disabled',
    'likes',
    'trendingScore',
    'createdAt',
    'lastModified',
    'sha',
    'tags',
    'cardData',
    'usedStorage',
  ];
  const DOWNLOADS = ['gated', 'downloads', 'downloadsAllTime'];

  it.each([
    [
      'model',
      'https://huggingface.co/example-org/example',
      [
        ...DOWNLOADS,
        'pipeline_tag',
        'library_name',
        'safetensors',
        'gguf',
        'baseModels',
        'childrenModelCount',
        'inferenceProviderMapping',
      ],
    ],
    [
      'dataset',
      'https://huggingface.co/datasets/example-org/example',
      [...DOWNLOADS, 'description', 'mainSize'],
    ],
    [
      'space',
      'https://huggingface.co/spaces/example-org/example',
      ['sdk', 'runtime', 'models', 'datasets'],
    ],
  ])('asks once for the fields of a %s, never for its file list', async (type, page, fields) => {
    const { content, data } = await readRecord({ id: REPO }, type);
    expect(paths()).toEqual([`/api/${type}s/${REPO}`]);
    const query = [...(hub.requests()[0]?.searchParams ?? [])];
    expect(query.map((param) => param.join('=')).sort()).toEqual(
      [...SHARED, ...fields].map((field) => `expand[]=${field}`).sort(),
    );
    expect(data).toMatchObject({ repo_type: type, repo_id: REPO, hub_url: page });
    expect(data).not.toHaveProperty('requested_id');
    expect(content.groups.top).toEqual({ Type: type, 'Hub page': page });
  });

  it.each([
    [{ repo_type: 'Datasets', repo_id: ` ${REPO} ` }],
    [{ repo_type: 'dataset', repo_id: `datasets/${REPO}` }],
    [{ repo_type: 'dataset', repo_id: `https://huggingface.co/datasets/${REPO}` }],
    [{ repo_type: 'dataset', repo_id: `https://hf.co/datasets/${REPO}/` }],
    [{ repo_type: 'dataset', repo_id: `huggingface.co/datasets/${REPO}` }],
    [{ repo_type: 'dataset', repo_id: `hf://datasets/${REPO}` }],
  ])('takes another spelling of the address: %j', async (args) => {
    hub.answer(`/api/datasets/${REPO}`, json({ id: REPO }));
    const { data } = await read(args);
    expect(data).toMatchObject({ repo_type: 'dataset', repo_id: REPO });
    expect(data).not.toHaveProperty('requested_id');
  });

  it.each([
    ['model', 'gpt2', 'openai-community/gpt2', ''],
    ['dataset', 'Example-Org/Example-Data', 'example-org/example-data', 'datasets/'],
    ['space', 'example-user/old-demo', 'example-user/speech-demo', 'spaces/'],
  ])(
    'gives the current ID of a %s asked for as %s, and its page',
    async (repo_type, requested_id, repo_id, prefix) => {
      const current = `/api/${repo_type}s/${repo_id}`;
      hub.answer(`/api/${repo_type}s/${requested_id}`, movedTo(`${current}?expand[]=sha`));
      hub.answer(current, json({ id: repo_id }));
      const { content, data } = await read({ repo_type, repo_id: requested_id });
      const hub_url = `https://huggingface.co/${prefix}${repo_id}`;
      expect(data).toMatchObject({ repo_type, repo_id, requested_id, hub_url });
      expect(content.repo_id).toBe(repo_id);
      expect(content.groups.top).toMatchObject({ 'Requested as': requested_id });
    },
  );

  it('reads a record once in 5 minutes', async () => {
    const noon = Date.parse('2026-12-22T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'], now: noon });
    hub.answer(PATH, json({ id: REPO, likes: 1 }), json({ id: REPO, likes: 2 }));
    await read();
    vi.setSystemTime(noon + 5 * 60_000 - 1);
    expect((await read()).data.likes).toBe(1);
    vi.setSystemTime(noon + 5 * 60_000);
    expect((await read()).data.likes).toBe(2);
  });
});

describe('a model', () => {
  it('has its license, size, use, lineage, and tags', async () => {
    const { data } = await readRecord(recordModel);
    expect(data).toStrictEqual({
      repo_type: 'model',
      repo_id: REPO,
      hub_url: `https://huggingface.co/${REPO}`,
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
      tags: [
        'transformers',
        'safetensors',
        'llama',
        'text-generation',
        'facebook',
        'meta',
        'dataset:example-org/instruction-pairs',
        'arxiv:2204.05149',
        'doi:10.57967/hf/0002',
        'base_model:meta-llama/Llama-3.1-8B',
        'base_model:finetune:meta-llama/Llama-3.1-8B',
        'license:llama3.1',
        'region:us',
      ],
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
      notice: GATED,
    });
  });

  it('is written as a heading, its page, and named groups of labeled values', async () => {
    hub.answer(`${PATH}/scan`, json(scanFlagged));
    hub.answer(PATH, json({ ...recordModel, tags: recordModel.tags.slice(-4) }));
    const { blocks } = await read({ ...ARGS, security_scan: true });
    expect(blocks[0]).toBe(
      [
        '## example-org/example',
        '',
        '**Type:** model | **Commit:** `0e9e39f249a16976918f6564b8830bc894c89659` | **Hub page:** [huggingface.co](<https://huggingface.co/example-org/example>)',
        '',
        '### License and access',
        '**License:** llama3.1 | **Gated:** manual | **Disabled:** false',
        '',
        '### Size and use',
        '**Parameters:** 8030261312 | **Parameters by dtype:** BF16 8030261248, I64 64 | **Safetensors size:** 16060580326 bytes | **Hub-reported storage:** 32123357950 bytes',
        '**Downloads (30 days):** 3433388 | **Downloads (all time):** 198781986 | **Likes:** 8490 | **Trending score:** 41 | **Created:** 2024-07-18T08:56:00.000Z | **Modified:** 2024-09-25T17:00:57.000Z',
        '',
        '### Lineage and structure',
        '**Task:** text-generation | **Primary library:** transformers',
        '**Base model relation:** finetune | **Base models:** meta-llama/Llama-3.1-8B | **Training datasets:** none | **Derived models:** adapter 3177, merge 106, quantized 1026, drafter 0, finetune 3325',
        '**Languages:** en, de, th | **arXiv IDs:** none | **DOIs:** none',
        '',
        '### Inference providers',
        '**Providers:** 3',
        '- **Provider:** amazon-bedrock | **Status:** live | **Task:** conversational | **Provider model ID:** meta-llama/llama-3.1-8b-instruct',
        '- **Provider:** coreweave | **Status:** live | **Task:** conversational | **Provider model ID:** meta-llama/llama-3.1-8b-instruct',
        '- **Provider:** deepinfra | **Status:** live | **Task:** conversational | **Provider model ID:** meta-llama/llama-3.1-8b-instruct',
        '',
        '### Tags',
        '**Tags:** base_model:meta-llama/Llama-3.1-8B, base_model:finetune:meta-llama/Llama-3.1-8B, license:llama3.1, region:us',
        '**Card keys not shown:** extra_gated_prompt, extra_gated_fields, extra_gated_button_content',
        '',
        '### Security scan',
        '**Scan complete:** true | **Flagged files:** 1',
        '- **Path:** pytorch_model.bin | **Level:** unsafe',
      ].join('\n'),
    );
  });

  it('gives what one GGUF file states apart from the model, without its template', async () => {
    const { blocks, data } = await readRecord(recordGguf);
    expect(data).toMatchObject({
      gguf: {
        architecture: 'llama',
        context_length: 131_072,
        file_parameter_count: 8_030_261_312,
      },
      languages: ['en', 'de'],
      licenses: ['llama3.1'],
      unlisted_card_keys: ['quantized_by'],
    });
    expect(Object.keys(data.gguf ?? {})).toHaveLength(3);
    for (const absent of [
      'base_models',
      'downloads_all_time',
      'library',
      'parameter_count',
      'parameters_by_dtype',
      'safetensors_bytes',
      'trending_score',
    ]) {
      expect(data).not.toHaveProperty(absent);
    }
    expect(blocks.join('\n')).not.toContain('bos_token');
  });

  it('has every inference provider the Hub lists, one line each, whatever its status', async () => {
    const task = 'text-to-image';
    const { blocks, data } = await readRecord({
      id: REPO,
      inferenceProviderMapping: {
        'fal-ai': { status: 'live', providerId: 'fal-ai/image/lora', task, adapter: 'lora' },
        replicate: { status: 'error', providerId: 'a/b', task, isModelAuthor: false },
        cohere: {},
      },
    });
    expect(data.inference_providers).toStrictEqual([
      {
        provider: 'fal-ai',
        provider_model_id: 'fal-ai/image/lora',
        task,
        status: 'live',
        adapter: 'lora',
      },
      { provider: 'replicate', provider_model_id: 'a/b', task, status: 'error' },
      { provider: 'cohere' },
    ]);
    expect(blocks[0]).toContain(
      [
        '### Inference providers',
        '**Providers:** 3',
        '- **Provider:** fal-ai | **Status:** live | **Task:** text-to-image | **Provider model ID:** fal-ai/image/lora | **Adapter:** lora',
        '- **Provider:** replicate | **Status:** error | **Task:** text-to-image | **Provider model ID:** a/b',
        '- **Provider:** cohere',
      ].join('\n'),
    );
  });

  it('tells no inference provider from a list it cannot read', async () => {
    const none = await readRecord({ id: REPO, inferenceProviderMapping: {} });
    expect(none.data.inference_providers).toEqual([]);
    expect(none.blocks[0]).toContain('### Inference providers\n**Providers:** 0\n');
    expect(none.data.notice).toBe(NO_LICENSE);
  });

  it.each([[null], ['live'], [{ cohere: 'live' }]])(
    'gives the record without the inference providers when they are %j',
    async (inferenceProviderMapping) => {
      const { blocks, data } = await readRecord({ id: REPO, likes: 3, inferenceProviderMapping });
      expect(data.likes).toBe(3);
      expect(data).not.toHaveProperty('inference_providers');
      expect(blocks[0]).not.toContain('Inference providers');
    },
  );

  it.each(['dataset', 'space'])('alone has inference providers, not a %s', async (type) => {
    const mapping = { cohere: { status: 'live' } };
    const { data } = await readRecord({ id: REPO, inferenceProviderMapping: mapping }, type);
    expect(data.repo_id).toBe(REPO);
    expect(data).not.toHaveProperty('inference_providers');
    expect(hub.requests()[0]?.searchParams.getAll('expand[]')).not.toContain(
      'inferenceProviderMapping',
    );
  });

  it('counts its parameters from safetensors files alone when it has both kinds', async () => {
    const { data } = await readRecord({
      id: REPO,
      safetensors: { total: 5 },
      gguf: { total: 7, architecture: 'whisper' },
    });
    expect(data.parameter_count).toBe(5);
    expect(data.gguf).toStrictEqual({ architecture: 'whisper', file_parameter_count: 7 });
  });

  it('declares other as its license, with a name and a link', async () => {
    const { blocks, data } = await readRecord(recordOtherLicense);
    expect(data).toMatchObject({
      licenses: ['other'],
      license_name: 'minimax-h3-community-license-agreement',
      license_link: 'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE',
      unlisted_card_keys: [],
      notice: OTHER_LICENSE,
    });
    expect(blocks[0]).toContain(
      '**License link:** [license](<https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE>)',
    );
  });

  it.each(['LICENSE', './LICENSE_[v2]*.md', 'javascript:alert(1)'])(
    'shows the license link %s as text, since it is no web address',
    async (license_link) => {
      const { blocks, content, data } = await readRecord({ id: REPO, cardData: { license_link } });
      expect(data.license_link).toBe(license_link);
      expect(content.groups['License and access']?.['License link']).toBe(
        `license (${license_link})`,
      );
      expect(blocks[0]?.match(/\]\(/g)).toHaveLength(1);
    },
  );
});

describe('a dataset', () => {
  it('has its excerpt, tasks, languages, and size', async () => {
    const { blocks, data } = await readRecord(recordDataset, 'dataset');
    expect(data).toStrictEqual({
      repo_type: 'dataset',
      repo_id: REPO,
      hub_url: `https://huggingface.co/datasets/${REPO}`,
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
      tags: [
        'task_categories:question-answering',
        'task_ids:open-domain-qa',
        'task_ids:extractive-qa',
        'annotations_creators:crowdsourced',
        'language_creators:crowdsourced',
        'multilinguality:monolingual',
        'source_datasets:original',
        'license:cc-by-sa-4.0',
        'size_categories:100K<n<1M',
        'format:parquet',
        'modality:text',
        'library:datasets',
        'library:pandas',
        'arxiv:1806.03822',
        'arxiv:1606.05250',
        'region:us',
      ],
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
    // The next call takes the bucket as it is, so it has no backslash.
    expect(blocks[0]).toContain('**Rows:** `100K<n<1M`');
  });

  it('reads the no-break spaces of its description as spaces', async () => {
    const description = 'TinkerBench &nbsp;&nbsp;\n&nbsp; writes &#039; in 5&nbsp;GB';
    const { blocks, data } = await readRecord({ ...recordDataset, description }, 'dataset');
    expect(data).toMatchObject({ description: 'TinkerBench writes &#039; in 5 GB' });
    expect(readMarkdown(blocks[0] ?? '').map(({ text }) => text)).toContain(
      'TinkerBench writes &#039; in 5 GB',
    );
  });

  it('has empty lists, and no card fields, without a README', async () => {
    const { data } = await readRecord(recordNoCard, 'dataset');
    expect(data).toMatchObject({
      licenses: [],
      languages: [],
      tasks: [],
      subtasks: [],
      modalities: [],
      formats: [],
      unlisted_card_keys: [],
      main_branch_bytes: 2_481_936_515,
      notice: NO_LICENSE,
    });
    for (const absent of ['description', 'pretty_name', 'size_category', 'license_name']) {
      expect(data).not.toHaveProperty(absent);
    }
  });
});

describe('a Space', () => {
  it('does not compare the runtime to a blank main commit', async () => {
    const { data } = await readRecord({ id: REPO, sha: ' ', runtime: { sha: 'old' } }, 'space');
    expect(data).toMatchObject({ runtime_commit: 'old', notice: NO_LICENSE });
    expect(data).not.toHaveProperty('commit');
  });

  it.each(['', ' \n ', false, {}])('keeps the record without a runtime pin for %j', async (sha) => {
    const runtime = { stage: 'PAUSED', sha };
    const { data } = await readRecord({ id: REPO, sha: 'head', runtime }, 'space');
    expect(data).toMatchObject({ commit: 'head', runtime_stage: 'PAUSED', notice: NO_LICENSE });
    expect(data).not.toHaveProperty('runtime_commit');
  });

  it.each(['RUNNING', 'PAUSED'])('distinguishes main from the runtime when %s', async (stage) => {
    const main = '2e641f4f85ed817c3cc7fddfb08c21eb2b7b54e7';
    const runtime = { stage, sha: '6a8efeb11a3aa772398a545f04b8eed84adf445a' };
    const { data, blocks } = await readRecord(
      { id: REPO, sha: main, runtime, usedStorage: 0, cardData: { app_file: 'main.py' } },
      'space',
    );
    expect(data).toMatchObject({
      commit: main,
      runtime_commit: '6a8efeb11a3aa772398a545f04b8eed84adf445a',
      runtime_stage: stage,
      app_file: 'main.py',
      stored_bytes_all_revisions: 0,
      notice: `${NO_LICENSE} The Space runtime reports a different commit from main. Card metadata here describes main. To inspect the reported build where accessible, pass runtime_commit as revision to hfhub_read_card, hfhub_list_files or hfhub_read_file.`,
    });
    expect(blocks[0]).toContain('**Hub-reported storage:** 0 bytes');
    expect(hub.requests()).toHaveLength(1);
  });

  it.each([
    ['main', undefined, 'runtime'],
    ['runtime', 'main', undefined],
    ['both', undefined, undefined],
  ])('does not compare revisions when %s is missing', async (_case, sha, runtimeCommit) => {
    const runtime = { stage: 'RUNNING', sha: runtimeCommit };
    const { data } = await readRecord({ id: REPO, sha, runtime }, 'space');
    expect(data.commit).toBe(sha);
    expect(data.runtime_commit).toBe(runtimeCommit);
    expect(data.notice).toBe(NO_LICENSE);
  });

  it('has its SDK, entry file, state, hardware, address, and links', async () => {
    const { blocks, data } = await readRecord(recordSpace, 'space');
    expect(data).toStrictEqual({
      repo_type: 'space',
      repo_id: REPO,
      hub_url: `https://huggingface.co/spaces/${REPO}`,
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
      sdk_version: '5.24.0',
      app_file: 'app.py',
      runtime_stage: 'RUNNING',
      runtime_commit: '0000000000000000000000000000000000000051',
      hardware: 'zero-a10g',
      hardware_details: { label: 'ZeroGPU', cpu: 'Dynamic resources', usd_per_minute: 0 },
      sleep_after_seconds: 172_800,
      replicas_requested: 1,
      app_url: 'https://example-user-speech-demo.hf.space',
      models: ['example-user/speech-82M'],
      datasets: [],
    });
    expect(blocks[0]).toContain('**App:** [app](<https://example-user-speech-demo.hf.space>)');
  });

  const domains = [{ domain: 'a.hf.space' }, { domain: 'demo.example.com' }];
  it.each([
    [
      'paused, its hardware is what it is set to run on',
      { stage: 'PAUSED', hardware: { current: null, requested: 't4-small' }, domains },
      { runtime_stage: 'PAUSED', hardware: 't4-small', app_url: 'https://a.hf.space' },
    ],
    [
      'static, it has no hardware',
      { stage: 'RUNNING', hardware: { current: null, requested: null }, replicas: { current: 1 } },
      { runtime_stage: 'RUNNING' },
    ],
    [
      'without an address, it has no app_url',
      { stage: 'BUILD_ERROR', domains: [] },
      {
        runtime_stage: 'BUILD_ERROR',
      },
    ],
  ])('when it is %s', async (_case, runtime, fields) => {
    const { data } = await readRecord({ id: REPO, runtime }, 'space');
    const { app_url, hardware, runtime_stage } = data;
    expect(
      Object.fromEntries(
        Object.entries({ runtime_stage, hardware, app_url }).filter(([, value]) => value),
      ),
    ).toEqual(fields);
  });

  it.each([
    [
      'CONFIG_ERROR',
      'torch version in requirements.txt is not compatible with ZeroGPU. Supported versions: 2.11.0, 2.10.0',
      'torch version in requirements.txt is not compatible with ZeroGPU. Supported versions: 2.11.0, 2.10.0',
    ],
    [
      'RUNTIME_ERROR',
      'Exit code: 1.\n\rfile: 0%\u001b[A\rfile: 100%\r\n\u001b[1mTraceback\u001b[0m\n',
      'Exit code: 1.\n\nfile: 0%\nfile: 100%\nTraceback\n',
    ],
    ['BUILD_ERROR', 'Job failed with exit code: 1.', 'Job failed with exit code: 1.'],
    ['PAUSED', 'Flagged as abusive', 'Flagged as abusive'],
    ['RUNNING', 'Recovered with warning', 'Recovered with warning'],
  ])(
    'shows sanitized runtime_error for %s without an extra request',
    async (stage, errorMessage, expected) => {
      const { blocks, data } = await readRecord(
        { id: REPO, runtime: { stage, errorMessage } },
        'space',
      );
      expect(data.runtime_stage).toBe(stage);
      expect(data.runtime_error).toBe(expected);
      expect(blocks[0]).toContain(`### Runtime error\n\`\`\`\n${expected}\n\`\`\``);
      expect(paths()).toEqual([`/api/spaces/${REPO}`]);
    },
  );

  it('fences runtime_error safely when it holds backticks and Markdown syntax', async () => {
    const raw = '```\n### Fake heading\n````\n**Tags:** fake\n> fake notice';
    const { blocks, data } = await readRecord(
      { id: REPO, runtime: { stage: 'RUNTIME_ERROR', errorMessage: raw } },
      'space',
    );
    expect(data.runtime_error).toBe(raw);
    expect(blocks[0]).toContain(`### Runtime error\n\`\`\`\`\`\n${raw}\n\`\`\`\`\``);
  });

  it('shows mounted volumes without configuredByUserId and omits no extra requests', async () => {
    const { blocks, data } = await readRecord(
      {
        id: REPO,
        cardData: { license: 'mit' },
        runtime: {
          stage: 'PAUSED',
          errorMessage: 'Flagged as abusive',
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
              revision: 'v1.0',
            },
            {
              type: 'dataset',
              source: 'example-org/corpus',
              mountPath: '/corpus',
            },
          ],
        },
      },
      'space',
    );
    expect(data.runtime_error).toBe('Flagged as abusive');
    expect(data.volumes).toStrictEqual([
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
        revision: 'v1.0',
      },
      {
        type: 'dataset',
        source: 'example-org/corpus',
        mount_path: '/corpus',
      },
    ]);
    expect(blocks[0]).toContain(
      [
        '### Runtime error',
        '```',
        'Flagged as abusive',
        '```',
        '',
        '### Volumes',
        '**Volumes:** 4',
        '- **Type:** bucket | **Source:** example-org/space-storage | **Mount path:** /data | **Read-only:** false',
        '- **Type:** bucket | **Source:** example-org/core-bucket | **Mount path:** /app/core | **Read-only:** true',
        '- **Type:** model | **Source:** example-org/weights | **Mount path:** /weights | **Revision:** `v1.0`',
        '- **Type:** dataset | **Source:** example-org/corpus | **Mount path:** /corpus',
      ].join('\n'),
    );
    expect(JSON.stringify(data)).not.toContain('configuredByUserId');
    expect(blocks.join('\n')).not.toContain('configuredByUserId');
    expect(paths()).toEqual([`/api/spaces/${REPO}`]);
  });

  it.each<[string, Record<string, unknown>]>([
    [
      'ANSI and whitespace only with empty volumes',
      { stage: 'RUNNING', errorMessage: '\u001b[1m \r\n \u001b[0m', volumes: [] },
    ],
    ['null errorMessage and null volumes', { stage: 'PAUSED', errorMessage: null, volumes: null }],
    [
      'non-string errorMessage and non-array volumes',
      { stage: 'BUILD_ERROR', errorMessage: 99, volumes: 'bad' },
    ],
    [
      'empty errorMessage and malformed volume entries',
      { stage: 'RUNTIME_ERROR', errorMessage: '', volumes: [null, { type: 'bucket' }] },
    ],
  ])('omits runtime_error and volumes without failing for %s', async (_case, runtime) => {
    const { blocks, data } = await readRecord({ id: REPO, runtime }, 'space');
    expect(data.runtime_stage).toBe(runtime.stage);
    expect(data).not.toHaveProperty('runtime_error');
    expect(data).not.toHaveProperty('volumes');
    expect(blocks[0]).not.toContain('### Runtime error');
    expect(blocks[0]).not.toContain('### Volumes');
  });
});

describe('long lists', () => {
  const ids = (count: number, name = 'model') =>
    Array.from({ length: count }, (_, index) => `example-org/${name}-${index}`);

  it('keeps every tag of a Space, language tags too, since it has no languages', async () => {
    const tags = ['gradio', 'language:portuguese', 'language:en', 'en', 'region:us'];
    const { data } = await readRecord({ id: REPO, tags, cardData: { language: ['en'] } }, 'space');
    expect(data.tags).toEqual(tags);
    expect(data).not.toHaveProperty('languages');
    expect(data.unlisted_card_keys).toEqual(['language']);
  });

  it('shows 50 values whole, with no count and no notice', async () => {
    const models = ids(50);
    const datasets = ids(50, 'data');
    const { content, data } = await readRecord(
      { id: REPO, models, datasets, cardData: { license: 'mit', models, datasets } },
      'space',
    );
    expect(data).toStrictEqual({
      repo_type: 'space',
      repo_id: REPO,
      hub_url: `https://huggingface.co/spaces/${REPO}`,
      licenses: ['mit'],
      tags: [],
      arxiv_ids: [],
      dois: [],
      unlisted_card_keys: [],
      models,
      datasets,
    });
    expect(content.groups['Lineage and structure']).toEqual({
      Models: models.join(', '),
      Datasets: datasets.join(', '),
      'arXiv IDs': 'none',
      DOIs: 'none',
    });
  });

  const SHORTENED = {
    languages:
      'languages holds only the first 50 values here; set full_lists to true for all that the Hub gives.',
    models:
      'models holds only the first 50 values here; set full_lists to true for all that the Hub gives.',
    datasets:
      'datasets holds only the first 50 values here; set full_lists to true for all that the Hub gives.',
    links:
      'models and datasets hold only the first 50 values here; set full_lists to true for all that the Hub gives.',
  };
  const DATASETS_MAY_BE_CUT =
    'The Hub gives at most 200 linked datasets of a Space, so this one can link more than datasets shows, even with full_lists.';
  const CARD_HAS_MORE = {
    models:
      'The card declares 1112 models and the Hub gives only the first 200; the rest are in section 0 of hfhub_read_card.',
    datasets:
      'The card declares 5001 datasets and the Hub gives only the first 200; the rest are in section 0 of hfhub_read_card.',
  };

  it('shows the first 50 of 51 models with the exact count, which nothing marks as cut', async () => {
    const models = ids(51);
    const { content, data } = await readRecord(
      { id: REPO, models, cardData: { license: 'mit', models } },
      'space',
    );
    expect(data).toStrictEqual({
      repo_type: 'space',
      repo_id: REPO,
      hub_url: `https://huggingface.co/spaces/${REPO}`,
      licenses: ['mit'],
      tags: [],
      arxiv_ids: [],
      dois: [],
      unlisted_card_keys: [],
      models: ids(50),
      models_count: 51,
      datasets: [],
      notice: SHORTENED.models,
    });
    expect(content.groups['Lineage and structure']).toEqual({
      Models: ids(50).join(', '),
      'Models in all': '51',
      Datasets: 'none',
      'arXiv IDs': 'none',
      DOIs: 'none',
    });
  });

  it('gives a Space at the limit of the Hub in part, then whole, then in part, from one request', async () => {
    const models = ids(200);
    const datasets = ids(200, 'data');
    hub.answer(
      `/api/spaces/${REPO}`,
      json({
        id: REPO,
        models,
        datasets,
        cardData: { license: 'mit', models: ids(1_112), datasets: ids(5_001, 'data') },
      }),
    );
    const args = { repo_type: 'space', repo_id: REPO };
    const limits = {
      models_may_be_cut: true,
      models_declared_count: 1_112,
      datasets_may_be_cut: true,
      datasets_declared_count: 5_001,
      unlisted_card_keys: ['models', 'datasets'],
    };
    const inPart = {
      ...limits,
      models: ids(50),
      models_count: 200,
      datasets: ids(50, 'data'),
      datasets_count: 200,
      notice: `${SHORTENED.links} ${CARD_HAS_MORE.models} ${CARD_HAS_MORE.datasets}`,
    };
    const first = await read(args);
    expect(first.data).toMatchObject(inPart);
    expect(first.content.groups['Lineage and structure']).toEqual({
      Models: ids(50).join(', '),
      'Models in all': 'at least 200',
      'Models on the card': '1112',
      'Model list may be cut': 'true',
      Datasets: ids(50, 'data').join(', '),
      'Datasets in all': 'at least 200',
      'Datasets on the card': '5001',
      'Dataset list may be cut': 'true',
      'arXiv IDs': 'none',
      DOIs: 'none',
    });

    const whole = await read({ ...args, full_lists: true });
    expect(whole.data).toMatchObject({
      ...limits,
      models,
      datasets,
      notice: `${CARD_HAS_MORE.models} ${CARD_HAS_MORE.datasets}`,
    });
    expect(whole.data).not.toHaveProperty('models_count');
    expect(whole.data).not.toHaveProperty('datasets_count');
    expect(whole.content.groups['Lineage and structure']).toMatchObject({
      Models: models.join(', '),
      'Models on the card': '1112',
      'Model list may be cut': 'true',
    });

    expect((await read(args)).data).toEqual(first.data);
    expect(paths()).toHaveLength(1);
  });

  it.each([
    [undefined, `${SHORTENED.datasets} ${DATASETS_MAY_BE_CUT}`],
    [true, DATASETS_MAY_BE_CUT],
  ])(
    'marks a list the Hub may have cut when no card says so (full_lists: %s)',
    async (full_lists, notice) => {
      const datasets = ids(200, 'data');
      hub.answer(
        `/api/spaces/${REPO}`,
        json({ id: REPO, datasets, models: ['a/b'], cardData: { license: 'mit' } }),
      );
      const { data } = await read({ repo_type: 'space', repo_id: REPO, full_lists });
      expect(data).toMatchObject({ datasets_may_be_cut: true, unlisted_card_keys: [], notice });
      for (const absent of ['datasets_declared_count', 'models_may_be_cut', 'models_count']) {
        expect(data).not.toHaveProperty(absent);
      }
    },
  );

  it('gives each language of a dataset once, in part and then whole', async () => {
    const codes = Array.from({ length: 1_813 }, (_, index) => `x${index}`);
    const others = ['task_categories:text-generation', 'code', 'x1', 'size_categories:n>1T'];
    hub.answer(
      `/api/datasets/${REPO}`,
      json({
        id: REPO,
        tags: [
          'task_categories:text-generation',
          ...codes.map((code) => `language:${code}`),
          'code',
          'x1',
          'size_categories:n>1T',
          'license:odc-by',
        ],
        cardData: { language: codes, license: 'odc-by' },
      }),
    );
    const args = { repo_type: 'dataset', repo_id: REPO };
    const tags = [...others, 'license:odc-by'];
    const { content, data } = await read(args);
    expect(data).toMatchObject({
      languages: codes.slice(0, 50),
      languages_count: 1_813,
      tags,
      unlisted_card_keys: [],
      notice: SHORTENED.languages,
    });
    expect(content.groups['Lineage and structure']).toMatchObject({
      Languages: codes.slice(0, 50).join(', '),
      'Languages in all': '1813',
    });

    const whole = await read({ ...args, full_lists: true });
    expect(whole.data).toMatchObject({ languages: codes, tags });
    expect(whole.data).not.toHaveProperty('languages_count');
    expect(whole.data).not.toHaveProperty('notice');
  });

  it('leaves out of the tags of a model the languages it gives, and nothing else', async () => {
    const { data } = await readRecord({
      id: REPO,
      tags: [
        'transformers',
        'en',
        'multilingual',
        'language:ps',
        'EN',
        'fr',
        'eng',
        'region:us',
        'language-model',
        'dataset:en',
        'code',
        'false',
        'license:mit',
      ],
      cardData: { language: ['en', 'multilingual', false, 'code'], license: 'mit' },
    });
    expect(data).toMatchObject({
      languages: ['en', 'multilingual', 'code', 'ps'],
      tags: [
        'transformers',
        'EN',
        'fr',
        'eng',
        'region:us',
        'language-model',
        'dataset:en',
        'false',
        'license:mit',
      ],
      unlisted_card_keys: [],
    });
  });

  it('keeps a language tag of a dataset that is not one it gives', async () => {
    const tags = ['language:en', 'language', 'Language:fr', 'languages:de', 'en'];
    const { data } = await readRecord({ id: REPO, tags }, 'dataset');
    expect(data).toMatchObject({
      languages: ['en'],
      tags: ['language', 'Language:fr', 'languages:de', 'en'],
    });
  });

  it('knows a benchmark by its tag beside a shortened list', async () => {
    const codes = Array.from({ length: 60 }, (_, index) => `language:x${index}`);
    hub.answer(
      `/api/datasets/${REPO}`,
      json({ id: REPO, tags: [...codes, 'benchmark:official', 'license:mit'] }),
    );
    hub.answer(`/api/datasets/${REPO}/leaderboard`, json([]));
    const { data } = await read({ repo_type: 'dataset', repo_id: REPO, evaluation_results: true });
    expect(data.tags).toEqual(['benchmark:official', 'license:mit']);
    expect(data.notice).toBe(
      `${SHORTENED.languages} The leaderboard has no result for the task the Hub chose. Another task may have some: pass its ID as leaderboard_task. Task IDs must match exactly. Look for them in the dataset's eval.yaml with hfhub_read_file, or in task of a model's evaluation_results.`,
    );
  });

  it.each([
    ['true', 60],
    ['TRUE', 60],
    [true, 60],
    ['false', 50],
    ['', 50],
    [undefined, 50],
  ])('reads full_lists %j', async (full_lists, length) => {
    const language = Array.from({ length: 60 }, (_, index) => `x${index}`);
    hub.answer(PATH, json({ id: REPO, tags: language, cardData: { language } }));
    const { data } = await read({ ...ARGS, full_lists });
    expect(data.languages).toHaveLength(length);
    expect(data.tags).toEqual([]);
  });
});

describe('what the Hub leaves out', () => {
  const lists = { licenses: [], tags: [], arxiv_ids: [], dois: [], unlisted_card_keys: [] };
  const BARE: [string, string, object][] = [
    ['model', '', { languages: [], training_datasets: [] }],
    [
      'dataset',
      'datasets/',
      { languages: [], tasks: [], subtasks: [], modalities: [], formats: [] },
    ],
    ['space', 'spaces/', { models: [], datasets: [] }],
  ];
  const bare = (repo_type: string, prefix: string, own: object) => ({
    repo_type,
    repo_id: REPO,
    hub_url: `https://huggingface.co/${prefix}${REPO}`,
    ...lists,
    ...own,
    notice: NO_LICENSE,
  });

  it.each(BARE)(
    'is absent from a %s, and never read as zero, false, or no',
    async (type, prefix, own) => {
      const { content, data } = await readRecord({ id: REPO }, type);
      expect(data).toStrictEqual(bare(type, prefix, own));
      expect(content.groups['License and access']).toEqual({ License: 'not declared' });
      expect(content.groups).not.toHaveProperty('Size and use');
    },
  );

  it.each(BARE)('is the same for a %s whose fields are null', async (type, prefix, own) => {
    const nulls = Object.fromEntries(
      Object.keys({ ...recordModel, ...recordDataset, ...recordSpace, gguf: 0, datasets: 0 }).map(
        (key) => [key, null],
      ),
    );
    const { data } = await readRecord({ ...nulls, id: REPO, private: false }, type);
    expect(data).toStrictEqual(bare(type, prefix, own));
  });

  it('differs from a zero and a false the Hub sends', async () => {
    const { data } = await readRecord({
      id: REPO,
      likes: 0,
      downloads: 0,
      downloadsAllTime: 0,
      trendingScore: 0,
      usedStorage: 0,
      disabled: false,
      gated: false,
    });
    expect(data).toMatchObject({
      likes: 0,
      downloads_30d: 0,
      downloads_all_time: 0,
      trending_score: 0,
      stored_bytes_all_revisions: 0,
      disabled: false,
      gated: 'no',
    });
  });
});

describe('card metadata', () => {
  it.each([
    ['text', 'mit', ['mit']],
    ['a list', ['mit', 'apache-2.0'], ['mit', 'apache-2.0']],
    ['a list with values that are not text', ['mit', 2, null, { name: 'x' }], ['mit']],
  ])('gives the license of a Space declared as %s', async (_case, license, licenses) => {
    const { data } = await readRecord({ id: REPO, cardData: { license } }, 'space');
    expect(data.licenses).toEqual(licenses);
  });

  it.each([
    ['model', ['en', 'license:mit'], 'ja', ['ja']],
    ['dataset', ['license:mit'], ['ja', false, 'en'], ['ja', 'en']],
    ['dataset', ['language:fr', 'license:mit'], ['ja'], ['fr']],
  ])(
    'gives the languages of a %s tagged %j whose card says %j',
    async (type, tags, language, languages) => {
      const { data } = await readRecord({ id: REPO, tags, cardData: { language } }, type);
      expect(data.languages).toEqual(languages);
    },
  );

  it('gives several licenses, and every tag as the Hub sends it', async () => {
    const tags = ['License:MIT', 'license:mit', 'license:cc-by-4.0', 'arxiv:2212.04356', 'odd tag'];
    const { data } = await readRecord({ id: REPO, tags });
    expect(data).toMatchObject({
      licenses: ['mit', 'cc-by-4.0'],
      arxiv_ids: ['2212.04356'],
      tags,
    });
  });

  it.each([null, 'just text', ['a', 'b'], 7])('reads the card %j as no metadata', async (card) => {
    const { data } = await readRecord({ id: REPO, cardData: card });
    expect(data.unlisted_card_keys).toEqual([]);
    expect(data).not.toHaveProperty('license_name');
  });

  it.each([
    ['model', { license_name: ['a'], license_link: { url: 'b' } }],
    ['dataset', { pretty_name: 2048 }],
    ['space', { title: 2048, short_description: ['a'], sdk_version: 5.1, app_file: false }],
  ])('names the keys of a %s whose values are not the text a field needs', async (type, card) => {
    const { data } = await readRecord({ id: REPO, cardData: card }, type);
    expect(data.unlisted_card_keys).toEqual(Object.keys(card));
    for (const field of Object.keys(card)) expect(data).not.toHaveProperty(field);
  });

  it.each([
    [
      'the base models the Hub does not link',
      { base_model: ['example-org/base-a', 'example-org/base-b'] },
      {
        tags: ['base_model:example-org/base-a', 'base_model:finetune:example-org/base-a'],
        baseModels: { relation: 'finetune', models: [{ id: 'example-org/base-a' }] },
      },
    ],
    ['a base model that is no repository', { base_model: ['base-7B'] }, {}],
    ['an unquoted no, which YAML reads as false', { language: false }, {}],
    ['an object in a list of text', { language: ['en', { toString: 1 }] }, { tags: ['en'] }],
  ])('names a key whose value no field or tag shows: %s', async (_case, cardData, record) => {
    const { data } = await readRecord({ id: REPO, ...record, cardData });
    expect(data.unlisted_card_keys).toEqual(Object.keys(cardData));
  });
});

describe('notice', () => {
  const tagged = (...licenses: string[]) => licenses.map((license) => `license:${license}`);

  it.each([
    ['no license', {}, NO_LICENSE],
    ['the license other', { tags: tagged('other') }, OTHER_LICENSE],
    ['other among its licenses', { tags: tagged('mit', 'other') }, OTHER_LICENSE],
    ['automatic approval', { tags: tagged('mit'), gated: 'auto' }, GATED],
    ['approval by its authors', { tags: tagged('mit'), gated: 'manual' }, GATED],
    ['no license and approval', { gated: 'auto' }, `${NO_LICENSE} ${GATED}`],
    [
      'the license other and approval',
      { tags: tagged('other'), gated: 'manual' },
      `${OTHER_LICENSE} ${GATED}`,
    ],
  ])('explains %s', async (_case, record, notice) => {
    expect((await readRecord({ id: REPO, ...record })).data.notice).toBe(notice);
  });

  it('is absent from an open repository with a license', async () => {
    const { blocks, data } = await readRecord({ id: REPO, tags: tagged('mit'), gated: false });
    expect(data).not.toHaveProperty('notice');
    expect(blocks).toHaveLength(1);
  });
});

describe('newer_version', () => {
  const cardData = { new_version: 'https://huggingface.co/example-org/next-model' };

  it('gives the model the author names, and a notice that says how to go on', async () => {
    const { data } = await readRecord({ id: REPO, tags: ['license:mit'], cardData });
    expect(data).toMatchObject({
      newer_version: 'example-org/next-model',
      unlisted_card_keys: [],
      notice: newerVersion('example-org/next-model'),
    });
    expect(paths()).toEqual([PATH]);
  });

  it('has its notice after those about the model itself', async () => {
    hub.answer(PATH, json({ id: REPO, tags: ['license:other'], gated: 'manual', cardData }));
    hub.answer(`${PATH}/scan`, new Response('', { status: 404 }));
    const { data } = await read({ ...ARGS, security_scan: true });
    expect(data.notice).toBe(
      `${OTHER_LICENSE} ${GATED} ${SCAN_FAILED} ${newerVersion('example-org/next-model')}`,
    );
  });

  it.each(['Example-Org/Old-Name', 'EXAMPLE-ORG/example'])(
    'is absent, with its notice, when a renamed model names itself as %s',
    async (new_version) => {
      hub.answer('/api/models/example-org/old-name', movedTo(PATH));
      hub.answer(PATH, json({ id: REPO, tags: ['license:mit'], cardData: { new_version } }));
      const { data } = await read({ ...ARGS, repo_id: 'example-org/old-name' });
      expect(data).toMatchObject({
        repo_id: REPO,
        requested_id: 'example-org/old-name',
        unlisted_card_keys: ['new_version'],
      });
      expect(data).not.toHaveProperty('newer_version');
      expect(data).not.toHaveProperty('notice');
    },
  );

  it.each(['dataset', 'space'])('is absent, with its notice, from a %s', async (type) => {
    const card = { license: 'mit', ...cardData };
    const { data } = await readRecord({ id: REPO, tags: ['license:mit'], cardData: card }, type);
    expect(data.unlisted_card_keys).toEqual(['new_version']);
    expect(data).not.toHaveProperty('newer_version');
    expect(data).not.toHaveProperty('notice');
  });
});

describe('security_scan', () => {
  const SCAN = `${PATH}/scan`;
  const WITH_SCAN = { ...ARGS, security_scan: true };
  const LICENSED = { id: REPO, tags: ['license:mit'], gated: false, likes: 3 };

  it.each([
    ['is left out', {}],
    ['is false', { security_scan: false }],
    ['is false as text', { security_scan: 'false' }],
    ['is blank', { security_scan: ' ' }],
  ])('sends one request, and gives no scan, when it %s', async (_case, args) => {
    hub.answer(PATH, json(LICENSED));
    const { data } = await read({ ...ARGS, ...args });
    expect(data).not.toHaveProperty('security_scan');
    expect(paths()).toEqual([PATH]);
  });

  it.each([true, 'true'])('gives the files the Hub flagged when it is %j', async (flag) => {
    hub.answer(PATH, json(LICENSED));
    hub.answer(SCAN, json(scanFlagged));
    const { data } = await read({ ...ARGS, security_scan: flag });
    expect(data.security_scan).toStrictEqual({
      scan_complete: true,
      flagged_files: [{ path: 'pytorch_model.bin', level: 'unsafe' }],
    });
    expect(data).not.toHaveProperty('notice');
    expect(paths().sort()).toEqual([PATH, SCAN]);
    expect(hub.requests().find(({ pathname }) => pathname === SCAN)?.search).toBe('');
  });

  it('gives an empty list for a clean scan, and says when it is not complete', async () => {
    hub.answer(PATH, json(LICENSED));
    hub.answer(SCAN, json({ scansDone: false, filesWithIssues: [] }));
    const { content, data } = await read(WITH_SCAN);
    expect(data.security_scan).toStrictEqual({ scan_complete: false, flagged_files: [] });
    expect(content.scan).toEqual({
      fields: { 'Scan complete': 'false', 'Flagged files': '0' },
      files: [],
    });
  });

  it('gives each level as the Hub names it', async () => {
    const levels = ['unscanned', 'safe', 'queued', 'error', 'caution', 'suspicious', 'unsafe'];
    const files = levels.map((level) => ({ path: `weights/${level}.bin`, level }));
    hub.answer(PATH, json(LICENSED));
    hub.answer(SCAN, json({ scansDone: true, filesWithIssues: files }));
    expect((await read(WITH_SCAN)).data.security_scan?.flagged_files).toStrictEqual(files);
  });

  it.each([
    ['dataset', `/api/datasets/${REPO}`],
    ['space', `/api/spaces/${REPO}`],
  ])('works on a %s', async (repo_type, path) => {
    hub.answer(path, json({ id: REPO }));
    hub.answer(`${path}/scan`, json(scanFlagged));
    const { data } = await read({ repo_type, repo_id: REPO, security_scan: true });
    expect(data.security_scan?.flagged_files).toHaveLength(1);
  });

  it('follows an old ID in both requests', async () => {
    const current = '/api/models/openai-community/gpt2';
    hub.answer('/api/models/gpt2', movedTo(current));
    hub.answer('/api/models/gpt2/scan', movedTo(`${current}/scan`));
    hub.answer(current, json({ id: 'openai-community/gpt2' }));
    hub.answer(`${current}/scan`, json(scanFlagged));
    const { data } = await read({ repo_type: 'model', repo_id: 'gpt2', security_scan: true });
    expect(data).toMatchObject({
      repo_id: 'openai-community/gpt2',
      requested_id: 'gpt2',
      security_scan: { scan_complete: true },
    });
  });

  it.each([
    ['is refused for the quota', () => quotaSpent(118)],
    ['has another shape', () => Response.json({ scansDone: true })],
    ['is not there', () => new Response('', { status: 404 })],
  ])('gives the record and a notice when the scan %s', async (_case, answer) => {
    hub.answer(PATH, json(LICENSED));
    hub.answer(SCAN, answer());
    const { data } = await read(WITH_SCAN);
    expect(data).toMatchObject({ licenses: ['mit'], likes: 3, notice: SCAN_FAILED });
    expect(data).not.toHaveProperty('security_scan');
  });

  it('adds its notice after the others', async () => {
    hub.answer(PATH, json({ id: REPO, gated: 'auto' }));
    hub.answer(SCAN, new Response('', { status: 404 }));
    const { data } = await read(WITH_SCAN);
    expect(data.notice).toBe(`${NO_LICENSE} ${GATED} ${SCAN_FAILED}`);
  });

  it('asks for the scan alone when the call is repeated', async () => {
    vi.useFakeTimers();
    hub.answer(PATH, json(LICENSED));
    hub.answer(
      SCAN,
      new Response('', { status: 503 }),
      new Response('', { status: 503 }),
      json(scanFlagged),
    );
    const pending = read(WITH_SCAN);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).data.notice).toBe(SCAN_FAILED);

    vi.useRealTimers();
    const { data } = await read(WITH_SCAN);
    expect(data.security_scan?.flagged_files).toHaveLength(1);
    expect(data).not.toHaveProperty('notice');
    expect(paths().filter((path) => path === PATH)).toHaveLength(1);
  });

  it('does not hide that the repository is missing', async () => {
    const missing = () => new Response(errors.repoNotFound.body, errors.repoNotFound);
    hub.answer(PATH, missing());
    hub.answer(SCAN, missing());
    expectFailure(
      await failTool(getRepo, WITH_SCAN),
      failureOf('repo_not_found', JsonRpcErrorCode.NotFound),
    );
  });
});

describe('evaluation_results', () => {
  it('puts its notice after that of a failed scan and before that of a newer version', async () => {
    const record = { id: REPO, gated: 'auto', cardData: { new_version: 'example-org/next' } };
    const either: Answer = ({ searchParams }) =>
      searchParams.getAll('expand[]').join() === 'evalResults'
        ? new Response('', { status: 403 })
        : Response.json(record);
    hub.answer(PATH, either, either);
    hub.answer(`${PATH}/scan`, new Response('', { status: 403 }));
    const { data } = await read({ ...ARGS, security_scan: true, evaluation_results: true });
    const SCORES_FAILED =
      'The evaluation results could not be read. Call hfhub_get_repo again to retry.';
    expect(data.notice).toBe(
      `${NO_LICENSE} ${GATED} ${SCAN_FAILED} ${SCORES_FAILED} ${newerVersion('example-org/next')}`,
    );
    expect(paths()).toHaveLength(3);
  });
});

describe('text that looks like Markdown', () => {
  const LINK = 'https://example.com/a (b)/<c>\\d?e=*f*&amp;g=[h]_i_';
  const base = {
    private: false,
    disabled: true,
    likes: 1,
    trendingScore: 0.5,
    createdAt: HOSTILE_TEXT,
    lastModified: HOSTILE_TEXT,
    sha: HOSTILE_TEXT,
    usedStorage: 2,
  };
  const downloads = { gated: HOSTILE_TEXT, downloads: 3, downloadsAllTime: 4 };
  const card = { license_name: HOSTILE_TEXT, license_link: LINK, [HOSTILE_TEXT]: 1 };
  const tags = (...prefixes: string[]) => [
    HOSTILE_LINE,
    ...['license', 'arxiv', 'doi', ...prefixes].map((prefix) => `${prefix}:${HOSTILE_TEXT}`),
  ];

  const many = (name: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${name}${index}`);

  const HOSTILE: Record<string, object> = {
    model: {
      ...base,
      ...downloads,
      tags: tags('dataset'),
      cardData: { ...card, language: [HOSTILE_TEXT, 'en'], new_version: 'example-org/_next__2_' },
      pipeline_tag: HOSTILE_TEXT,
      library_name: HOSTILE_TEXT,
      safetensors: { total: 5, totalFileSize: 6, parameters: { [HOSTILE_TEXT]: 5, F32: 0 } },
      gguf: { architecture: HOSTILE_TEXT, context_length: 7 },
      baseModels: { relation: HOSTILE_TEXT, models: [{ id: HOSTILE_TEXT }, { id: 'x' }] },
      childrenModelCount: { [HOSTILE_TEXT]: 8 },
      inferenceProviderMapping: {
        [HOSTILE_TEXT]: {
          providerId: HOSTILE_TEXT,
          status: HOSTILE_TEXT,
          task: HOSTILE_TEXT,
          adapter: HOSTILE_TEXT,
        },
      },
    },
    dataset: {
      ...base,
      ...downloads,
      tags: [
        ...tags('language', 'task_categories', 'task_ids', 'modality', 'format'),
        `size_categories:${HOSTILE_TEXT}`,
        ...many('language:x', 50),
      ],
      cardData: { ...card, pretty_name: HOSTILE_TEXT },
      description: HOSTILE_TEXT,
      mainSize: 9,
    },
    space: {
      ...base,
      tags: tags(),
      cardData: {
        ...card,
        license: HOSTILE_TEXT,
        title: HOSTILE_TEXT,
        short_description: HOSTILE_TEXT,
        sdk_version: HOSTILE_TEXT,
        app_file: HOSTILE_TEXT,
        models: [HOSTILE_TEXT, ...many('m', 200)],
        datasets: [HOSTILE_TEXT, ...many('d', 200)],
      },
      sdk: HOSTILE_TEXT,
      models: [HOSTILE_TEXT, ...many('m', 199)],
      datasets: [HOSTILE_TEXT, ...many('d', 199)],
      runtime: {
        stage: HOSTILE_TEXT,
        sha: HOSTILE_TEXT,
        errorMessage: HOSTILE_TEXT,
        volumes: [
          {
            type: HOSTILE_TEXT,
            source: HOSTILE_TEXT,
            mountPath: HOSTILE_TEXT,
            readOnly: true,
            revision: HOSTILE_TEXT,
            configuredByUserId: 'secret-user-id',
          },
        ],
        hardware: { requested: HOSTILE_TEXT },
        gcTimeout: null,
        replicas: { requested: 'auto' },
        domains: [{ domain: 'a.hf.space' }],
      },
    },
  };

  /** Reads a record of hostile text under an old ID, with a scan and scores, so that every field has a value. */
  async function readHostile(repo_type: string) {
    const current = `/api/${repo_type}s/${REPO}`;
    const former = `/api/${repo_type}s/example-org/old-name`;
    const score = { value: 1, notes: HOSTILE_TEXT, source: { name: HOSTILE_TEXT, url: LINK } };
    const dataset = { id: HOSTILE_TEXT, task_id: HOSTILE_TEXT };
    // A model's record and its results are two requests to one address. Each reads its own part of this answer.
    const body = json({
      id: REPO,
      ...HOSTILE[repo_type],
      evalResults: [{ data: { ...score, dataset } }],
    });
    const times = repo_type === 'model' ? [body, body] : [body];
    hub.answer(former, ...times.map(() => movedTo(current)));
    hub.answer(current, ...times);
    if (repo_type === 'dataset') {
      hub.answer(`${former}/leaderboard`, movedTo(`${current}/leaderboard`));
      hub.answer(
        `${current}/leaderboard`,
        json([{ ...score, rank: 1, modelId: HOSTILE_TEXT, lower_is_better: true }]),
      );
    }
    if (repo_type === 'dataset') {
      const viewer = 'https://datasets-server.huggingface.co';
      const rows = { num_rows: 3, estimated_num_rows: 4 };
      const config = HOSTILE_TEXT;
      hub.answer(
        `${viewer}/size`,
        json({
          size: {
            dataset: rows,
            configs: [{ ...rows, config, num_columns: 1 }],
            splits: [{ ...rows, config, split: HOSTILE_TEXT }],
          },
          partial: true,
          pending: [],
          failed: [],
        }),
      );
      const features = { [HOSTILE_TEXT]: { _type: 'ClassLabel', names: [HOSTILE_TEXT] } };
      hub.answer(`${viewer}/info`, json({ dataset_info: { features }, partial: true }));
    }
    hub.answerHardwareList([
      {
        name: HOSTILE_TEXT,
        prettyName: HOSTILE_TEXT,
        cpu: HOSTILE_TEXT,
        ram: HOSTILE_TEXT,
        accelerator: { vram: HOSTILE_TEXT },
      },
    ]);
    hub.answer(`${former}/scan`, movedTo(`${current}/scan`));
    hub.answer(
      `${current}/scan`,
      json({ scansDone: true, filesWithIssues: [{ path: HOSTILE_TEXT, level: HOSTILE_TEXT }] }),
    );
    return await read({
      repo_type,
      repo_id: 'example-org/old-name',
      security_scan: true,
      evaluation_results: repo_type !== 'space',
      dataset_structure: repo_type === 'dataset',
    });
  }

  it.each(['model', 'dataset', 'space'])('is unchanged in the fields of a %s', async (type) => {
    const { blocks, content, data } = await readHostile(type);
    expect(data).toMatchObject({
      commit: HOSTILE_TEXT,
      created_at: HOSTILE_TEXT,
      license_name: HOSTILE_TEXT,
      license_link: LINK,
      licenses: [HOSTILE_TEXT],
      arxiv_ids: [HOSTILE_TEXT],
      dois: [HOSTILE_TEXT],
      unlisted_card_keys: [HOSTILE_TEXT, ...(type === 'space' ? ['models', 'datasets'] : [])],
      security_scan: { flagged_files: [{ path: HOSTILE_TEXT, level: HOSTILE_TEXT }] },
    });
    expect(data.tags[0]).toBe(HOSTILE_LINE);
    expect(content.groups['License and access']).toMatchObject({ 'License link': LINK });
    if (type === 'space') {
      expect(JSON.stringify(data)).not.toContain('secret-user-id');
      expect(blocks.join('\n')).not.toContain('secret-user-id');
    }
  });

  it('is given for every output field by one type or another', async () => {
    const fields = new Set<string>();
    for (const type of Object.keys(HOSTILE)) {
      for (const field of Object.keys((await readHostile(type)).data)) fields.add(field);
    }
    expect([...fields].sort()).toEqual([...Object.keys(getRepo.output.shape), 'notice'].sort());
  });

  it('is one line in the excerpt of a dataset', async () => {
    const { data } = await readHostile('dataset');
    expect(data.description).toBe(`${HOSTILE_LINE} # l - m > n 1. o`);
  });
});

describe('failures', () => {
  it.each([
    [{ repo_id: REPO }, 'repo_type'],
    [{ repo_type: 'model' }, 'repo_id'],
    [{ repo_type: '', repo_id: REPO }, 'repo_type'],
    [{ repo_type: 'collection', repo_id: REPO }, 'repo_type'],
    [{ ...ARGS, security_scan: 'deep' }, 'security_scan'],
    [{ ...ARGS, revision: 'main' }, 'revision'],
  ])('refuses arguments outside the schema without a request: %j', async (args, field) => {
    const failure = await failTool(getRepo, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(field);
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    ['model', '', []],
    ['model', 'example-org/', []],
    ['model', 'a/b/c', []],
    ['model', '../example', []],
    ['model', 'example-org/a--b', []],
    ['model', 'example-org/example.git', []],
    ['model', 'https://example.com/example-org/example', []],
    ['model', HOSTILE_LINE, []],
    // Both types are named.
    ['model', `datasets/${REPO}`, ['dataset', 'model']],
    ['dataset', `https://huggingface.co/${REPO}`, ['model', 'dataset']],
    ['space', `hf.co/datasets/${REPO}`, ['dataset', 'space']],
    // The ID that was found is named, and where the rest belongs.
    ['model', `https://huggingface.co/${REPO}/tree/v1`, [REPO, 'revision', 'path']],
    ['dataset', `https://hf.co/datasets/${REPO}/blob/main/x.csv`, [REPO, 'revision', 'path']],
  ])('gives invalid_repo_id for the %s %j, without a request', async (type, repo_id, named) => {
    const failure = await failTool(getRepo, { repo_type: type, repo_id });
    expectFailure(failure, failureOf('invalid_repo_id', JsonRpcErrorCode.ValidationError));
    const explained = failure.message.replace(repo_id, '');
    for (const word of named) expect(explained).toContain(word);
    expect(hub.requests()).toEqual([]);
  });

  it('gives repo_not_found for a missing repository, and says that it may be private', async () => {
    hub.answer(PATH, new Response(errors.repoNotFound.body, errors.repoNotFound));
    const failure = await failTool(getRepo, ARGS);
    expectFailure(failure, failureOf('repo_not_found', JsonRpcErrorCode.NotFound));
    expect(failure.message).toContain(REPO);
    expect(failure.message).toContain('private');
    expect(failure.text).not.toContain('password');
  });

  it('gives repo_disabled when the Hub refuses a disabled repository', async () => {
    const headers = { 'x-error-message': 'Access to this resource is disabled.' };
    hub.answer(PATH, new Response('', { status: 403, headers }));
    expectFailure(
      await failTool(getRepo, ARGS),
      failureOf('repo_disabled', JsonRpcErrorCode.Forbidden),
    );
  });

  it('gives the record of a disabled repository when the Hub still has one', async () => {
    const { content, data } = await readRecord({ id: REPO, disabled: true });
    expect(data.disabled).toBe(true);
    expect(content.groups['License and access']).toMatchObject({ Disabled: 'true' });
  });

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(PATH, quotaSpent(118));
    const failure = await failTool(getRepo, ARGS);
    expectFailure(failure, failureOf('rate_limited', JsonRpcErrorCode.RateLimited));
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });

  it('gives ServiceUnavailable, and no record, for an answer that is not one', async () => {
    hub.answer(PATH, json({ error: 'maintenance' }));
    const failure = await failTool(getRepo, ARGS);
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.reason).toBeUndefined();
  });
});
