/**
 * @fileoverview Read-only client for the Hugging Face Hub and its dataset viewer: one method per thing the tools read, each answered from the cache when it can be.
 * @module services/huggingface-hub/hub-service
 */

import type { Context, z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import { type Copy, DailyCopy, ResponseCache } from './cache.js';
import {
  type ConfigurationDetails,
  ConfigurationInfoSchema,
  type DatasetSize,
  DatasetSizeSchema,
  toConfigurationDetails,
  toDatasetSize,
  toRefusal,
  type ViewerRefusal,
} from './dataset-viewer.js';
import {
  type Leaderboard,
  LeaderboardSchema,
  type ModelEvaluation,
  ModelEvaluationSchema,
  toLeaderboard,
  toModelEvaluation,
} from './evaluation.js';
import {
  type AnswerReader,
  buildHubUrl,
  type HubAnswer,
  HubHttp,
  type HubRequest,
  type MaybePrivate,
  readJson,
  requestUrl,
} from './http.js';
import { currentRepoId } from './identifiers.js';
import {
  type RecordSource,
  toDatasetRecord,
  toDatasetRow,
  toModelRecord,
  toModelRow,
  toRefRows,
  toSecurityScan,
  toSpaceRecord,
  toSpaceRow,
  toTreeEntry,
} from './normalize.js';
import {
  DatasetRecordSchema,
  DatasetSchema,
  FolderSizeSchema,
  ModelRecordSchema,
  ModelSchema,
  OrganizationNameSchema,
  RefsSchema,
  SecurityScanSchema,
  SpaceRecordSchema,
  SpaceSchema,
  TreeSchema,
  UserNameSchema,
} from './schemas.js';
import { HardwareListSchema, type SpaceHardware, toHardwareByName } from './space-hardware.js';
import { readContent } from './text-file.js';
import type {
  DatasetRow,
  DatasetSearch,
  DatasetSort,
  ModelRow,
  ModelSearch,
  NameCheck,
  RefList,
  RepoAddress,
  RepoFile,
  RepoRecord,
  RepoRef,
  RepoType,
  ResolvedFilter,
  SearchPage,
  SecurityScan,
  SpaceRow,
  SpaceSearch,
  TreePage,
  TreeQuery,
  Vocabulary,
  VocabularyKind,
  VocabularyRepoType,
} from './types.js';
import { VocabularyStore } from './vocabulary.js';

const LISTING_TTL_MS = 60_000;
const CONTENT_TTL_MS = 5 * 60_000;
/** Wait after the hardware list could not be read. No caller asked for it, so during an outage a Space's record must not try it each time. */
const HARDWARE_RETRY_WAIT_MS = 60_000;

const README = 'README.md';

/** Path segment for each repository type. */
const COLLECTIONS: Readonly<Record<RepoType, string>> = {
  model: 'models',
  dataset: 'datasets',
  space: 'spaces',
};

/** The Hub's name for each sort order. */
const SORT_KEYS: Readonly<Record<DatasetSort, string>> = {
  downloads: 'downloads',
  likes: 'likes',
  trending: 'trendingScore',
  created: 'createdAt',
  modified: 'lastModified',
  size: 'mainSize',
};

/** Fields to ask for. A record requested without a list comes with every file name, which is megabytes on a large repository. */
const SHARED_FIELDS = ['private', 'likes', 'trendingScore', 'createdAt', 'lastModified', 'tags'];
const DOWNLOAD_FIELDS = ['gated', 'downloads', 'downloadsAllTime'];
const MODEL_FIELDS = [
  ...SHARED_FIELDS,
  ...DOWNLOAD_FIELDS,
  'pipeline_tag',
  'library_name',
  'safetensors',
  'baseModels',
  'inferenceProviderMapping',
];
const DATASET_FIELDS = [...SHARED_FIELDS, ...DOWNLOAD_FIELDS, 'description', 'mainSize'];
const SPACE_FIELDS = [...SHARED_FIELDS, 'sdk', 'runtime', 'models', 'datasets', 'cardData'];
const RECORD_FIELDS = ['disabled', 'sha', 'usedStorage'];

type Param = readonly [name: string, value: string | number | boolean | undefined];

/** Drops the parameters that have no value. */
const toQuery = (params: readonly Param[]): [string, string][] =>
  params.flatMap(([name, value]): [string, string][] =>
    value === undefined ? [] : [[name, String(value)]],
  );

const expand = (fields: readonly string[]): Param[] =>
  fields.map((field): Param => ['expand[]', field]);

/** A search filter on one tag, given the prefix that kind of tag has. */
const tagged = (prefix: string, value: string | undefined): Param => [
  'filter',
  value === undefined ? undefined : prefix + value,
];

const asWritten = (tags: readonly string[] = []): Param[] =>
  tags.map((tag): Param => ['filter', tag]);

/** Both bounds in one parameter: `min:1000,max:2000`. */
function parameterRange({ maxParameters, minParameters }: ModelSearch): string | undefined {
  const bounds = toQuery([
    ['min', minParameters],
    ['max', maxParameters],
  ]);
  return bounds.length > 0 ? bounds.map((bound) => bound.join(':')).join(',') : undefined;
}

const apiPath = (repo: RepoRef, ...rest: string[]): string[] => [
  'api',
  COLLECTIONS[repo.type],
  ...repo.id.split('/'),
  ...rest,
];

/** The repository's own pages, where a model's address does not name its type. */
export const sitePath = (repo: RepoRef, ...rest: string[]): string[] => [
  ...(repo.type === 'model' ? [] : [COLLECTIONS[repo.type]]),
  ...repo.id.split('/'),
  ...rest,
];

const splitPath = (path: string | undefined): string[] => path?.split('/') ?? [];

const urlOf = (req: HubRequest): string => requestUrl(req).href;

/** @param route - The path segment that follows the ID; undefined when the ID ends the path. */
function toAddress(answer: HubAnswer, repo: RepoRef, route?: string): RepoAddress {
  const repo_id = currentRepoId(answer.url, repo, route);
  return repo_id === repo.id ? { repo_id } : { repo_id, requested_id: repo.id };
}

/** Takes the cursor alone from the `Link` header, so no upstream URL travels with it. */
function nextCursor({ headers }: HubAnswer, operation: string): { hubCursor?: string } {
  const next = /<([^>]*)>;\s*rel="next"/.exec(headers.get('link') ?? '')?.[1];
  if (next === undefined) return {};
  const hubCursor = URL.parse(next)?.searchParams.get('cursor');
  if (hubCursor) return { hubCursor };
  throw serviceUnavailable(
    `Hugging Face says the ${operation} has more pages but not how to reach them.`,
    { retryable: false },
  );
}

function toRepoFile(answer: HubAnswer, address: RepoAddress): RepoFile {
  const commit = answer.headers.get('x-repo-commit');
  if (!commit) {
    throw serviceUnavailable('Hugging Face sent a file without naming the commit it is from.', {
      retryable: false,
    });
  }
  return { address, commit, content: readContent(answer.body), sizeBytes: answer.body.byteLength };
}

/** Whether `error` is this server's own failure with that `reason`. */
export const hasReason = (error: unknown, reason: string): boolean =>
  error instanceof McpError && error.data?.reason === reason;

const toNameCheck = (sent: string, current: string): NameCheck =>
  current === sent ? { status: 'exact', sent } : { status: 'other', sent, current };

/** How one repository type is searched. */
interface SearchSpec<Repo extends MaybePrivate, Row> {
  params: readonly Param[];
  schema: z.ZodType<Repo>;
  toRow: (repo: Repo) => Row;
  type: RepoType;
}

/** How one repository type's record is read. */
interface RecordSpec<Repo extends MaybePrivate> {
  fields: readonly string[];
  schema: z.ZodType<Repo>;
  toRecord: (repo: Repo, source: RecordSource) => RepoRecord;
}

export class HubService {
  readonly #cache = new ResponseCache();
  readonly #hardware: DailyCopy<ReadonlyMap<string, SpaceHardware>>;
  readonly #http: HubHttp;
  readonly #vocabularies: VocabularyStore;

  constructor(config: AppConfig) {
    this.#http = new HubHttp({
      token: getServerConfig().hfToken,
      version: config.mcpServerVersion,
    });
    this.#vocabularies = new VocabularyStore(this.#http);
    const operation = 'Space hardware list';
    this.#hardware = new DailyCopy({
      operation,
      retryWaitMs: HARDWARE_RETRY_WAIT_MS,
      waitsWithoutCopy: true,
      load: (scope) =>
        this.#http.request(
          { operation, quota: 'api', segments: ['api', 'spaces', 'hardware'] },
          { read: (answer) => toHardwareByName(readJson(answer, HardwareListSchema, operation)) },
          scope,
        ),
    });
  }

  searchModels(query: ModelSearch, ctx: Context): Promise<SearchPage<ModelRow>> {
    const relation = query.baseModelRelation;
    return this.#search(
      {
        type: 'model',
        schema: ModelSchema,
        toRow: toModelRow,
        params: [
          ['search', query.query],
          ['author', query.author],
          ['pipeline_tag', query.task],
          tagged('', query.library),
          tagged('', query.language),
          tagged('license:', query.license),
          tagged(relation ? `base_model:${relation}:` : 'base_model:', query.baseModel),
          tagged('dataset:', query.trainedOnDataset),
          tagged('arxiv:', query.arxivId),
          ...asWritten(query.tags),
          ['num_parameters', parameterRange(query)],
          ['gated', query.gated],
          ['inference_provider', query.inferenceProvider],
          ['sort', SORT_KEYS[query.sort]],
          ['limit', query.limit],
          ['cursor', query.hubCursor],
          ...expand(MODEL_FIELDS),
        ],
      },
      ctx,
    );
  }

  searchDatasets(query: DatasetSearch, ctx: Context): Promise<SearchPage<DatasetRow>> {
    return this.#search(
      {
        type: 'dataset',
        schema: DatasetSchema,
        toRow: toDatasetRow,
        params: [
          ['search', query.query],
          ['author', query.author],
          tagged('task_categories:', query.task),
          tagged('language:', query.language),
          tagged('license:', query.license),
          tagged('size_categories:', query.sizeCategory),
          tagged('modality:', query.modality),
          tagged('format:', query.format),
          tagged('arxiv:', query.arxivId),
          ...asWritten(query.tags),
          ['gated', query.gated],
          ['sort', SORT_KEYS[query.sort]],
          ['limit', query.limit],
          ['cursor', query.hubCursor],
          ...expand(DATASET_FIELDS),
        ],
      },
      ctx,
    );
  }

  searchSpaces(query: SpaceSearch, ctx: Context): Promise<SearchPage<SpaceRow>> {
    return this.#search(
      {
        type: 'space',
        schema: SpaceSchema,
        toRow: toSpaceRow,
        params: [
          ['search', query.query],
          ['author', query.author],
          tagged('', query.sdk),
          ...asWritten(query.tags),
          ['models', query.usesModel],
          ['datasets', query.usesDataset],
          ['sort', SORT_KEYS[query.sort]],
          ['limit', query.limit],
          ['cursor', query.hubCursor],
          ...expand(SPACE_FIELDS),
        ],
      },
      ctx,
    );
  }

  getRepo(repo: RepoRef, ctx: Context): Promise<RepoRecord> {
    switch (repo.type) {
      case 'model':
        return this.#record(
          repo,
          {
            fields: [...MODEL_FIELDS, ...RECORD_FIELDS, 'cardData', 'gguf', 'childrenModelCount'],
            schema: ModelRecordSchema,
            toRecord: toModelRecord,
          },
          ctx,
        );
      case 'dataset':
        return this.#record(
          repo,
          {
            fields: [...DATASET_FIELDS, ...RECORD_FIELDS, 'cardData'],
            schema: DatasetRecordSchema,
            toRecord: toDatasetRecord,
          },
          ctx,
        );
      case 'space':
        return this.#record(
          repo,
          {
            fields: [...SPACE_FIELDS, ...RECORD_FIELDS],
            schema: SpaceRecordSchema,
            toRecord: toSpaceRecord,
          },
          ctx,
        );
    }
  }

  /** Checks a repository ID against the one its record gives. A failure that says nothing about the ID is thrown, so the result is never `unchecked`. */
  checkRepoId(repo: RepoRef, ctx: Context): Promise<NameCheck> {
    return this.#checkOnce(apiPath(repo), async () => {
      try {
        const { repo_id } = await this.getRepo(repo, ctx);
        return toNameCheck(repo.id, repo_id);
      } catch (error) {
        if (hasReason(error, 'repo_not_found')) return { status: 'missing', sent: repo.id };
        if (hasReason(error, 'repo_disabled')) return { status: 'disabled', sent: repo.id };
        throw error;
      }
    });
  }

  /**
   * Checks the name of a user or an organization, which the Hub finds in any case. It is asked for an organization first, since that takes one request, and for a user when there is none. A failure that says nothing about the name is thrown, as by {@link checkRepoId}.
   *
   * @param name - Has the form of a namespace, as `isNamespace()` tells.
   */
  checkAccount(name: string, ctx: Context): Promise<NameCheck> {
    const operation = 'account lookup';
    const at = (kind: 'organizations' | 'users'): HubRequest => ({
      account: name,
      operation,
      quota: 'api',
      segments: ['api', kind, name, 'overview'],
    });
    const read = (kind: 'organizations' | 'users', schema: z.ZodType<string>) =>
      this.#http.request(at(kind), { read: (answer) => readJson(answer, schema, operation) }, ctx);
    // The name is kept under one address, whichever kind of account has it.
    const load = async (): Promise<string> => {
      try {
        return await read('organizations', OrganizationNameSchema);
      } catch (error) {
        if (!hasReason(error, 'account_not_found')) throw error;
        return await read('users', UserNameSchema);
      }
    };
    const { segments } = at('organizations');
    return this.#checkOnce(segments, async () => {
      try {
        const address = urlOf(at('organizations'));
        return toNameCheck(name, await this.#cache.getOrLoad(address, CONTENT_TTL_MS, load));
      } catch (error) {
        if (hasReason(error, 'account_not_found')) return { status: 'missing', sent: name };
        throw error;
      }
    });
  }

  getSecurityScan(repo: RepoRef, ctx: Context): Promise<SecurityScan> {
    const operation = 'security scan';
    return this.#get(
      { operation, quota: 'api', segments: apiPath(repo, 'scan'), target: { repo } },
      (answer) => toSecurityScan(readJson(answer, SecurityScanSchema, operation)),
      CONTENT_TTL_MS,
      ctx,
    );
  }

  /** The results come from a request of their own, so that a change in them cannot fail the model's record. */
  getModelEvaluation(id: string, ctx: Context): Promise<ModelEvaluation> {
    const operation = 'evaluation results';
    const repo: RepoRef = { type: 'model', id };
    return this.#get(
      {
        operation,
        quota: 'api',
        segments: apiPath(repo),
        query: toQuery(expand(['evalResults'])),
        target: { repo },
      },
      (answer) => toModelEvaluation(readJson(answer, ModelEvaluationSchema, operation)),
      CONTENT_TTL_MS,
      ctx,
    );
  }

  /**
   * @param id - A dataset ID with a namespace. The Hub reads `/api/datasets/{name}/leaderboard` as the dataset `{name}/leaderboard`, so an ID without one never reaches its leaderboard, not even by a redirect.
   * @param task - The Hub picks one when this is undefined, and does not say which.
   */
  getLeaderboard(id: string, task: string | undefined, ctx: Context): Promise<Leaderboard> {
    const operation = 'leaderboard';
    const repo: RepoRef = { type: 'dataset', id };
    return this.#get(
      {
        operation,
        quota: 'api',
        segments: apiPath(repo, 'leaderboard'),
        query: toQuery([
          // Without this the Hub can leave derived models out, by a setting of the dataset that its answer does not mention.
          ['base_model', false],
          ['task_id', task],
        ]),
        target: { repo },
      },
      (answer) => toLeaderboard(readJson(answer, LeaderboardSchema, operation)),
      CONTENT_TTL_MS,
      ctx,
    );
  }

  /** The hardware the Hub lists for Spaces, by name. Not every tier that a Space can run on is in the list. */
  getSpaceHardware(signal: AbortSignal): Promise<Copy<ReadonlyMap<string, SpaceHardware>>> {
    return this.#hardware.get(signal);
  }

  /**
   * The configurations and splits of a dataset with their rows, from the dataset viewer.
   *
   * @param id - The dataset's current ID. The viewer refuses a former one.
   */
  getDatasetSize(id: string, ctx: Context): Promise<DatasetSize | ViewerRefusal> {
    const operation = 'dataset size';
    return this.#askViewer(
      { operation, quota: 'viewer', segments: ['size'], query: [['dataset', id]] },
      (answer) => toDatasetSize(readJson(answer, DatasetSizeSchema, operation), answer),
      ctx,
    );
  }

  /**
   * The columns of one configuration, from the dataset viewer.
   *
   * @param id - As for {@link getDatasetSize}.
   * @param config - The configuration's name. Its case counts: a dataset can have two that differ in nothing else.
   */
  getConfigurationDetails(
    id: string,
    config: string,
    ctx: Context,
  ): Promise<ConfigurationDetails | ViewerRefusal> {
    const operation = 'dataset configuration';
    const query = [
      ['dataset', id],
      ['config', config],
    ] as const;
    return this.#askViewer(
      { operation, quota: 'viewer', segments: ['info'], query },
      (answer) =>
        toConfigurationDetails(
          config,
          readJson(answer, ConfigurationInfoSchema, operation),
          answer,
        ),
      ctx,
    );
  }

  /** Throws `path_not_found` when nothing, or a folder, is at `path`. */
  readTextFile(
    repo: RepoRef,
    file: { path: string; revision: string },
    ctx: Context,
  ): Promise<RepoFile> {
    const at = (route: 'raw' | 'resolve'): HubRequest => ({
      operation: 'file read',
      quota: 'files',
      segments: sitePath(repo, route, file.revision, ...splitPath(file.path)),
      target: { repo, ...file },
    });
    const readAt = (route: 'raw' | 'resolve') =>
      this.#http.request(
        at(route),
        { read: (answer) => toRepoFile(answer, toAddress(answer, repo, route)) },
        ctx,
      );
    return this.#cache.getOrLoad(urlOf(at('raw')), CONTENT_TTL_MS, async () => {
      try {
        return await readAt('raw');
      } catch (error) {
        if (file.path !== README || !hasReason(error, 'repo_gated')) throw error;
        // `/resolve/` alone gives out a gated repository's README. It serves an old ID without saying what the current one is, so `/raw/` goes first.
        return await readAt('resolve');
      }
    });
  }

  /** Undefined when the repository has no README.md at the revision. */
  async readCard(repo: RepoRef, revision: string, ctx: Context): Promise<RepoFile | undefined> {
    try {
      return await this.readTextFile(repo, { path: README, revision }, ctx);
    } catch (error) {
      if (hasReason(error, 'path_not_found')) return;
      throw error;
    }
  }

  listTree(repo: RepoRef, query: TreeQuery, ctx: Context): Promise<TreePage> {
    const operation = 'file list';
    const { path, revision } = query;
    return this.#get(
      {
        operation,
        quota: 'api',
        segments: apiPath(repo, 'tree', revision, ...splitPath(path)),
        query: toQuery([
          ['recursive', query.recursive || undefined],
          ['expand', query.includeLastCommit || undefined],
          ['limit', query.limit],
          ['cursor', query.hubCursor],
        ]),
        target: { repo, path, revision },
      },
      (answer) => ({
        address: toAddress(answer, repo, 'tree'),
        entries: readJson(answer, TreeSchema, operation).map(toTreeEntry),
        ...nextCursor(answer, operation),
      }),
      LISTING_TTL_MS,
      ctx,
    );
  }

  /** Bytes under a folder at any depth; the root when `path` is absent. */
  getFolderSize(
    repo: RepoRef,
    folder: { path?: string | undefined; revision: string },
    ctx: Context,
  ): Promise<number> {
    const operation = 'folder size';
    return this.#get(
      {
        operation,
        quota: 'api',
        segments: apiPath(repo, 'treesize', folder.revision, ...splitPath(folder.path)),
        target: { repo, ...folder },
      },
      (answer) => readJson(answer, FolderSizeSchema, operation).size,
      LISTING_TTL_MS,
      ctx,
    );
  }

  listRefs(repo: RepoRef, ctx: Context): Promise<RefList> {
    const operation = 'list of branches and tags';
    return this.#get(
      { operation, quota: 'api', segments: apiPath(repo, 'refs'), target: { repo } },
      (answer) => ({
        address: toAddress(answer, repo, 'refs'),
        refs: toRefRows(readJson(answer, RefsSchema, operation)),
      }),
      LISTING_TTL_MS,
      ctx,
    );
  }

  /** Throws `vocabulary_unavailable` when the list never loaded and the Hub cannot be read. */
  getVocabulary(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    ctx: Context,
  ): Promise<Vocabulary> {
    return this.#vocabularies.get(repoType, kind, ctx.signal);
  }

  /** Never throws because a vocabulary failed to load: `status` is `unchecked` then. */
  resolveFilterValue(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    input: string,
    ctx: Context,
  ): Promise<ResolvedFilter> {
    return this.#vocabularies.resolve(repoType, kind, input, ctx.signal);
  }

  dispose(): void {
    this.#http.dispose();
    this.#cache.clear();
    this.#vocabularies.clear();
  }

  /** Keeps what a check found, a missing name included, for as long as the empty page that raised the question, so that repeating a search spends no more of the quota that every caller shares. */
  #checkOnce(segments: readonly string[], check: () => Promise<NameCheck>): Promise<NameCheck> {
    return this.#cache.getOrLoad(`${buildHubUrl(segments).href}#check`, LISTING_TTL_MS, check);
  }

  /** Asks the dataset viewer. What it says of a dataset it has nothing on is a result; a failure that says nothing about the dataset is thrown. */
  async #askViewer<T>(
    req: HubRequest,
    read: AnswerReader<T>['read'],
    ctx: Context,
  ): Promise<T | ViewerRefusal> {
    try {
      return await this.#get(req, read, CONTENT_TTL_MS, ctx);
    } catch (error) {
      const refusal = toRefusal(error);
      if (refusal) return refusal;
      throw error;
    }
  }

  /** Sends a request that never carries `HF_TOKEN`, unless the cache has its result. */
  #get<T>(req: HubRequest, read: AnswerReader<T>['read'], ttlMs: number, ctx: Context): Promise<T> {
    return this.#cache.getOrLoad(urlOf(req), ttlMs, () => this.#http.request(req, { read }, ctx));
  }

  #search<Repo extends MaybePrivate, Row>(
    { params, schema, toRow, type }: SearchSpec<Repo, Row>,
    ctx: Context,
  ): Promise<SearchPage<Row>> {
    const operation = `${type} search`;
    const req: HubRequest = {
      operation,
      quota: 'api',
      segments: ['api', COLLECTIONS[type]],
      query: toQuery(params),
    };
    return this.#cache.getOrLoad(urlOf(req), LISTING_TTL_MS, async () => {
      const { next, repos } = await this.#http.request(
        req,
        {
          read: (answer) => ({
            next: nextCursor(answer, operation),
            repos: readJson(answer, schema.array(), operation),
          }),
          repositories: (page) => page.repos,
        },
        ctx,
      );
      return { ...next, rows: repos.map(toRow) };
    });
  }

  #record<Repo extends MaybePrivate>(
    repo: RepoRef,
    { fields, schema, toRecord }: RecordSpec<Repo>,
    ctx: Context,
  ): Promise<RepoRecord> {
    const operation = `${repo.type} record`;
    const req: HubRequest = {
      operation,
      quota: 'api',
      segments: apiPath(repo),
      query: toQuery(expand(fields)),
      target: { repo },
    };
    return this.#cache.getOrLoad(urlOf(req), CONTENT_TTL_MS, async () => {
      const { address, found } = await this.#http.request(
        req,
        {
          read: (answer) => ({
            address: toAddress(answer, repo),
            found: readJson(answer, schema, operation),
          }),
          repositories: (record) => [record.found],
        },
        ctx,
      );
      const page = buildHubUrl(sitePath({ type: repo.type, id: address.repo_id }));
      return toRecord(found, { ...address, hub_url: page.href });
    });
  }
}

let service: HubService | undefined;

/** Creates the process-wide service. Called once, from `setup()`. */
export function initHubService(config: AppConfig): void {
  service = new HubService(config);
}

/** @throws when `initHubService()` has not run. */
export function getHubService(): HubService {
  if (!service) throw new Error('HubService is not initialized. Call initHubService() in setup().');
  return service;
}

/** Releases the pacers and caches. Called from `teardown()`. */
export function disposeHubService(): void {
  service?.dispose();
  service = undefined;
}
