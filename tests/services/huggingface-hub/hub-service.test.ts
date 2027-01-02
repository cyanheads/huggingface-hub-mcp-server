/**
 * @fileoverview Tests for every `HubService` method over a scripted `fetch`: the address and query it sends, what it returns, its second page, how long its answer is kept, and whether `HF_TOKEN` may go with it. Expected values come from docs/design.md: each tool's Upstream paragraph and parameter table, "Caching", and "`HF_TOKEN`".
 * @module tests/services/huggingface-hub/hub-service.test
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { parseConfig, parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubService } from '@/services/huggingface-hub/hub-service.js';
import type {
  DatasetSearch,
  ModelSearch,
  RepoRef,
  SpaceSearch,
} from '@/services/huggingface-hub/types.js';
import viewer from '../../fixtures/huggingface-hub/dataset-viewer.json' with { type: 'json' };
import errors from '../../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import evaluationModel from '../../fixtures/huggingface-hub/evaluation-model.json' with {
  type: 'json',
};
import leaderboard from '../../fixtures/huggingface-hub/leaderboard.json' with { type: 'json' };
import { readCard } from '../../fixtures/huggingface-hub/read-card.js';
import recordDataset from '../../fixtures/huggingface-hub/record-dataset.json' with {
  type: 'json',
};
import recordModel from '../../fixtures/huggingface-hub/record-model.json' with { type: 'json' };
import recordSpace from '../../fixtures/huggingface-hub/record-space.json' with { type: 'json' };
import refs from '../../fixtures/huggingface-hub/refs.json' with { type: 'json' };
import scanFlagged from '../../fixtures/huggingface-hub/scan-flagged.json' with { type: 'json' };
import searchDatasets from '../../fixtures/huggingface-hub/search-datasets.json' with {
  type: 'json',
};
import searchModels from '../../fixtures/huggingface-hub/search-models.json' with { type: 'json' };
import searchSpaces from '../../fixtures/huggingface-hub/search-spaces.json' with { type: 'json' };
import successHeaders from '../../fixtures/huggingface-hub/success-headers.json' with {
  type: 'json',
};
import tree from '../../fixtures/huggingface-hub/tree.json' with { type: 'json' };
import vocabularyModels from '../../fixtures/huggingface-hub/vocabulary-models.json' with {
  type: 'json',
};
import {
  FAKE_TOKEN,
  hang,
  scriptHub,
  UNPRIVILEGED_IDENTITY,
  unreachable,
} from '../../helpers/hub-fetch.js';

const hub = scriptHub();

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const WHOAMI = '/api/whoami-v2';
const COMMIT = '41f01f3fe87f28c78e2fbf8b568835947dd65ed9';

const MODEL: RepoRef = { type: 'model', id: 'example-org/example-model' };
const DATASET: RepoRef = { type: 'dataset', id: 'example-org/example-data' };
const SPACE: RepoRef = { type: 'space', id: 'example-user/speech-demo' };

type ServiceModule = typeof import('@/services/huggingface-hub/hub-service.js');

/** The service module with `HF_TOKEN` set as given. The configuration is read once per module, so each setting has a module of its own. */
async function loadModule(token: string | undefined): Promise<ServiceModule> {
  vi.stubEnv('HF_TOKEN', token);
  vi.resetModules();
  const loaded = await import('@/services/huggingface-hub/hub-service.js');
  const { getServerConfig } = await import('@/config/server-config.js');
  getServerConfig();
  return loaded;
}

let keylessModule: ServiceModule;
let tokenModule: ServiceModule;

beforeAll(async () => {
  // The framework loads ./.env once per process. Loading it here keeps a developer's own file from setting the token.
  parseEnvConfig(z.object({}), {});
  keylessModule = await loadModule(undefined);
  tokenModule = await loadModule(FAKE_TOKEN);
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const config = { ...parseConfig(), mcpServerVersion: '1.2.3' };

let service: HubService;
let ctx: Context;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z') });
  vi.spyOn(logger, 'warning').mockImplementation(() => undefined);
  service = new keylessModule.HubService(config);
  ctx = createMockContext();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const recorded = (name: keyof typeof errors): Response =>
  new Response(errors[name].body, {
    status: errors[name].status,
    headers: errors[name].headers as Record<string, string>,
  });

const file = (body: string | Uint8Array<ArrayBuffer>): Response =>
  new Response(body, { headers: { 'content-type': 'text/plain', 'x-repo-commit': COMMIT } });

const redirectTo = (location: string) => new Response(null, { status: 307, headers: { location } });

/** The query of one request, apart from its `expand[]` fields, as sorted `name=value` pairs. */
const paramsOf = (index = 0): string[] =>
  (hub.requests[index]?.query ?? [])
    .filter(([name]) => name !== 'expand[]')
    .map((pair) => pair.join('='))
    .sort();

/** The fields one request asked for, sorted. */
const fieldsOf = (index = 0): string[] =>
  (hub.requests[index]?.query ?? [])
    .filter(([name]) => name === 'expand[]')
    .map(([, value]) => value)
    .sort();

const urls = () => hub.requests.map(({ url }) => url);

/** Each request so far, as its path and whether it carried the token. */
const trail = () =>
  hub.requests.map(({ authorization, path }) => [path, authorization === `Bearer ${FAKE_TOKEN}`]);

const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error('Expected a failure.');
    },
    (error: unknown) => error,
  );

/** The cursors in the recorded `Link` headers, decoded. */
const SEARCH_CURSOR =
  'eyIkb3IiOlt7ImRvd25sb2FkcyI6MTQ5NjMxNywiX2lkIjp7IiRndCI6IjYyMWZmZGMxMzY0NjhkNzA5ZjE3ZWE2MiJ9fSx7ImRvd25sb2FkcyI6eyIkbHQiOjE0OTYzMTd9fSx7ImRvd25sb2FkcyI6bnVsbH1dfQ==';
const TREE_CURSOR =
  'ZXlKbWFXeGxYMjVoYldVaU9pSlNSVUZFVFVVdWJXUWlMQ0owY21WbFgyOXBaQ0k2SWpabU1UTTVOemxtTW1Nd01URmpNMkkxWVRCak4yTXpaRE0wTm1RelkyTXhabUV6TW1NM016TWlmUT09OjI=';

describe('searches', () => {
  const models = (query: Partial<ModelSearch> = {}) =>
    service.searchModels({ limit: 25, sort: 'downloads', ...query }, ctx);
  const datasets = (query: Partial<DatasetSearch> = {}) =>
    service.searchDatasets({ limit: 10, sort: 'downloads', ...query }, ctx);
  const spaces = (query: Partial<SpaceSearch> = {}) =>
    service.searchSpaces({ limit: 25, sort: 'likes', ...query }, ctx);

  describe('searchModels', () => {
    beforeEach(() => hub.on('/api/models', Response.json([])));

    it('always asks for the fields its rows need, sorted and limited', async () => {
      await models();
      expect(hub.requests).toHaveLength(1);
      expect(hub.requests[0]?.path).toBe('/api/models');
      expect(paramsOf()).toEqual(['limit=25', 'sort=downloads']);
      expect(fieldsOf()).toEqual([
        'baseModels',
        'createdAt',
        'downloads',
        'downloadsAllTime',
        'gated',
        'inferenceProviderMapping',
        'lastModified',
        'library_name',
        'likes',
        'pipeline_tag',
        'private',
        'safetensors',
        'tags',
        'trendingScore',
      ]);
    });

    it.each<[string, Partial<ModelSearch>, string[]]>([
      ['query', { query: 'whisper turbo' }, ['search=whisper turbo']],
      ['author', { author: 'openai' }, ['author=openai']],
      ['task', { task: 'text-generation' }, ['pipeline_tag=text-generation']],
      ['library', { library: 'transformers' }, ['filter=transformers']],
      ['language, a bare code', { language: 'ja' }, ['filter=ja']],
      ['license', { license: 'mit' }, ['filter=license:mit']],
      ['base model', { baseModel: 'a/b' }, ['filter=base_model:a/b']],
      [
        'base model with a relation, in place of the plain form',
        { baseModel: 'a/b', baseModelRelation: 'quantized' },
        ['filter=base_model:quantized:a/b'],
      ],
      ['training dataset', { trainedOnDataset: 'a/data' }, ['filter=dataset:a/data']],
      ['paper', { arxivId: '2212.04356' }, ['filter=arxiv:2212.04356']],
      ['lower parameter bound', { minParameters: 1_000 }, ['num_parameters=min:1000']],
      ['lower parameter bound of 0', { minParameters: 0 }, ['num_parameters=min:0']],
      ['upper parameter bound', { maxParameters: 2_000 }, ['num_parameters=max:2000']],
      [
        'both parameter bounds, in one parameter',
        { maxParameters: 3_000_000_000, minParameters: 1_000 },
        ['num_parameters=min:1000,max:3000000000'],
      ],
      ['gated', { gated: true }, ['gated=true']],
      ['not gated', { gated: false }, ['gated=false']],
      [
        'inference providers, in one parameter',
        { inferenceProvider: 'cerebras,fal-ai' },
        ['inference_provider=cerebras,fal-ai'],
      ],
      [
        'tags, one filter each and as written',
        { tags: ['gguf', 'region:us', 'Mixed Case'] },
        ['filter=Mixed Case', 'filter=gguf', 'filter=region:us'],
      ],
    ])('sends %s', async (_case, query, params) => {
      await models(query);
      expect(paramsOf()).toEqual([...params, 'limit=25', 'sort=downloads'].sort());
    });

    it('sends every filter together', async () => {
      await models({
        arxivId: '2401.12345',
        author: 'example-org',
        baseModel: 'a/b',
        baseModelRelation: 'adapter',
        gated: false,
        hubCursor: 'abc=',
        inferenceProvider: 'all',
        language: 'en',
        library: 'peft',
        license: 'apache-2.0',
        limit: 7,
        maxParameters: 2,
        minParameters: 1,
        query: 'tiny',
        sort: 'likes',
        tags: ['moe'],
        task: 'text-generation',
        trainedOnDataset: 'a/data',
      });
      expect(paramsOf()).toEqual([
        'author=example-org',
        'cursor=abc=',
        'filter=arxiv:2401.12345',
        'filter=base_model:adapter:a/b',
        'filter=dataset:a/data',
        'filter=en',
        'filter=license:apache-2.0',
        'filter=moe',
        'filter=peft',
        'gated=false',
        'inference_provider=all',
        'limit=7',
        'num_parameters=min:1,max:2',
        'pipeline_tag=text-generation',
        'search=tiny',
        'sort=likes',
      ]);
    });

    it.each([
      ['downloads', 'downloads'],
      ['likes', 'likes'],
      ['trending', 'trendingScore'],
      ['created', 'createdAt'],
      ['modified', 'lastModified'],
    ] as const)('sorts by %s as %s', async (sort, key) => {
      await models({ sort });
      expect(paramsOf()).toEqual(['limit=25', `sort=${key}`]);
    });
  });

  describe('searchDatasets', () => {
    beforeEach(() => hub.on('/api/datasets', Response.json([])));

    it('always asks for the fields its rows need, sorted and limited', async () => {
      await datasets();
      expect(hub.requests[0]?.path).toBe('/api/datasets');
      expect(paramsOf()).toEqual(['limit=10', 'sort=downloads']);
      expect(fieldsOf()).toEqual([
        'createdAt',
        'description',
        'downloads',
        'downloadsAllTime',
        'gated',
        'lastModified',
        'likes',
        'mainSize',
        'private',
        'tags',
        'trendingScore',
      ]);
    });

    it.each<[string, Partial<DatasetSearch>, string[]]>([
      ['query and author', { author: 'a', query: 'qa' }, ['author=a', 'search=qa']],
      ['task', { task: 'question-answering' }, ['filter=task_categories:question-answering']],
      ['language, with its prefix', { language: 'ja' }, ['filter=language:ja']],
      ['license', { license: 'cc-by-4.0' }, ['filter=license:cc-by-4.0']],
      ['size category', { sizeCategory: '1K<n<10K' }, ['filter=size_categories:1K<n<10K']],
      ['modality', { modality: 'text' }, ['filter=modality:text']],
      ['format', { format: 'parquet' }, ['filter=format:parquet']],
      ['paper', { arxivId: '1806.03822' }, ['filter=arxiv:1806.03822']],
      ['gated', { gated: true }, ['gated=true']],
      [
        'tags as written',
        { tags: ['task_ids:extractive-qa', 'medical'] },
        ['filter=medical', 'filter=task_ids:extractive-qa'],
      ],
    ])('sends %s', async (_case, query, params) => {
      await datasets(query);
      expect(paramsOf()).toEqual([...params, 'limit=10', 'sort=downloads'].sort());
    });

    it('sends every filter together', async () => {
      await datasets({
        format: 'json',
        language: 'en',
        license: 'mit',
        modality: 'text',
        sizeCategory: 'n>1T',
        tags: ['synthetic'],
        task: 'text-generation',
      });
      expect(paramsOf()).toEqual([
        'filter=format:json',
        'filter=language:en',
        'filter=license:mit',
        'filter=modality:text',
        'filter=size_categories:n>1T',
        'filter=synthetic',
        'filter=task_categories:text-generation',
        'limit=10',
        'sort=downloads',
      ]);
    });

    it.each([
      ['size', 'mainSize'],
      ['trending', 'trendingScore'],
    ] as const)('sorts by %s as %s', async (sort, key) => {
      await datasets({ sort });
      expect(paramsOf()).toEqual(['limit=10', `sort=${key}`]);
    });
  });

  describe('searchSpaces', () => {
    beforeEach(() => hub.on('/api/spaces', Response.json([])));

    it('always asks for the fields its rows need, sorted and limited', async () => {
      await spaces();
      expect(hub.requests[0]?.path).toBe('/api/spaces');
      expect(paramsOf()).toEqual(['limit=25', 'sort=likes']);
      expect(fieldsOf()).toEqual([
        'cardData',
        'createdAt',
        'datasets',
        'lastModified',
        'likes',
        'models',
        'private',
        'runtime',
        'sdk',
        'tags',
        'trendingScore',
      ]);
    });

    it.each<[string, Partial<SpaceSearch>, string[]]>([
      ['query and author', { author: 'a', query: 'tts' }, ['author=a', 'search=tts']],
      ['SDK', { sdk: 'gradio' }, ['filter=gradio']],
      ['tags as written', { tags: ['mcp-server'] }, ['filter=mcp-server']],
      ['model used', { usesModel: 'a/b' }, ['models=a/b']],
      ['dataset used', { usesDataset: 'a/data' }, ['datasets=a/data']],
    ])('sends %s', async (_case, query, params) => {
      await spaces(query);
      expect(paramsOf()).toEqual([...params, 'limit=25', 'sort=likes'].sort());
    });
  });

  /** The three searches, for what they have in common. */
  const searches = [
    {
      name: 'searchModels',
      path: '/api/models',
      page: searchModels,
      search: (target: HubService, hubCursor?: string, limit = 2) =>
        target.searchModels({ hubCursor, license: 'mit', limit, sort: 'downloads' }, ctx),
    },
    {
      name: 'searchDatasets',
      path: '/api/datasets',
      page: searchDatasets,
      search: (target: HubService, hubCursor?: string, limit = 2) =>
        target.searchDatasets({ hubCursor, license: 'mit', limit, sort: 'downloads' }, ctx),
    },
    {
      name: 'searchSpaces',
      path: '/api/spaces',
      page: searchSpaces,
      search: (target: HubService, hubCursor?: string, limit = 2) =>
        target.searchSpaces({ hubCursor, limit, sdk: 'docker', sort: 'likes' }, ctx),
    },
  ];

  describe.each(searches)('$name', ({ path, page, search }) => {
    const withNext = (rows: object[], cursor = SEARCH_CURSOR) =>
      Response.json(rows, {
        headers: {
          link: `<https://huggingface.co${path}?limit=2&cursor=${encodeURIComponent(cursor)}>; rel="next"`,
        },
      });

    it('returns a row per repository, in Hub order', async () => {
      hub.on(path, Response.json(page));
      const { rows } = await search(service);
      expect(rows.map(({ repo_id }) => repo_id)).toEqual(page.map(({ id }) => id));
    });

    it('continues with the cursor of the page before and everything else unchanged', async () => {
      hub.on(path, withNext(page.slice(0, 2)), Response.json(page.slice(2, 3)));
      const first = await search(service);
      expect(first.hubCursor).toBe(SEARCH_CURSOR);
      const second = await search(service, first.hubCursor);
      expect(second).not.toHaveProperty('hubCursor');
      expect(second.rows.map(({ repo_id }) => repo_id)).toEqual([page[2]?.id]);
      expect(paramsOf(1)).toEqual([...paramsOf(0), `cursor=${SEARCH_CURSOR}`].sort());
      expect(fieldsOf(1)).toEqual(fieldsOf(0));
    });

    it('returns no rows and no cursor for an empty page', async () => {
      hub.on(path, Response.json([]));
      expect(await search(service)).toEqual({ rows: [] });
    });

    it('fails on a next page it cannot reach, rather than calling this one the last', async () => {
      hub.on(
        path,
        Response.json(page, { headers: { link: `<https://huggingface.co${path}>; rel="next"` } }),
      );
      expect(await rejectionOf(search(service))).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
      });
    });

    it('keeps a page for 60 seconds, by its whole query', async () => {
      hub.on(path, Response.json(page), Response.json([]), Response.json([]));
      const first = await search(service);
      vi.advanceTimersByTime(60 * SECOND_MS - 1);
      expect(await search(service)).toEqual(first);
      expect(hub.requests).toHaveLength(1);

      await search(service, undefined, 3);
      expect(hub.requests).toHaveLength(2);

      vi.advanceTimersByTime(1);
      expect(await search(service)).toEqual({ rows: [] });
      expect(hub.requests).toHaveLength(3);
    });

    it('does not keep a failure', async () => {
      hub.on(path, new Response('', { status: 400 }), Response.json(page));
      await rejectionOf(search(service));
      expect((await search(service)).rows).toHaveLength(page.length);
    });

    describe('with an accepted HF_TOKEN', () => {
      let tokenService: HubService;

      beforeEach(() => {
        tokenService = new tokenModule.HubService(config);
        hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
      });

      it('sends it, and keeps a page of public repositories', async () => {
        hub.on(path, withNext(page));
        const first = await search(tokenService);
        expect(first.rows).toHaveLength(page.length);
        expect(await search(tokenService)).toEqual(first);
        expect(trail()).toEqual([
          [WHOAMI, true],
          [path, true],
        ]);
      });

      it.each([
        ['one private row', [...page.slice(0, 1), { ...page[1], private: true }]],
        ['one row without the flag', [{ ...page[0], private: undefined }, ...page.slice(1, 2)]],
      ])('returns and keeps only the keyless page after %s', async (_case, rows) => {
        const keylessPage = () => withNext(page.slice(0, 2), 'a2V5bGVzcw==');
        hub.on(path, withNext(rows, 'd2l0aCB0b2tlbg=='), keylessPage());
        const answer = await search(tokenService);
        expect(answer.hubCursor).toBe('a2V5bGVzcw==');
        expect(trail()).toEqual([
          [WHOAMI, true],
          [path, true],
          [path, false],
        ]);

        // The second read comes from the cache, which holds the keyless page alone.
        expect(await search(tokenService)).toEqual(answer);
        expect(hub.requests).toHaveLength(3);

        // A server without a token gives the same answer, cursor included.
        hub.on(path, keylessPage());
        expect(await search(service)).toEqual(answer);
      });
    });
  });

  it('reads the cursor of a recorded Link header', async () => {
    hub.on(
      '/api/models',
      Response.json(searchModels, { headers: successHeaders.searchPage.headers }),
    );
    expect((await models()).hubCursor).toBe(SEARCH_CURSOR);
  });

  it('keeps each kind of search apart', async () => {
    hub.on('/api/models', Response.json([]));
    hub.on('/api/datasets', Response.json([]));
    await models({ limit: 5 });
    await datasets({ limit: 5 });
    expect(hub.requests).toHaveLength(2);
  });
});

describe('getRepo', () => {
  const SHARED = [
    'cardData',
    'createdAt',
    'disabled',
    'lastModified',
    'likes',
    'private',
    'sha',
    'tags',
    'trendingScore',
    'usedStorage',
  ];
  const DOWNLOADS = ['downloads', 'downloadsAllTime', 'gated'];

  const types = [
    {
      repo: MODEL,
      path: '/api/models/example-org/example-model',
      page: 'https://huggingface.co/example-org/example-model',
      record: { ...recordModel, id: MODEL.id },
      fields: [
        ...SHARED,
        ...DOWNLOADS,
        'baseModels',
        'childrenModelCount',
        'gguf',
        'inferenceProviderMapping',
        'library_name',
        'pipeline_tag',
        'safetensors',
      ],
    },
    {
      repo: DATASET,
      path: '/api/datasets/example-org/example-data',
      page: 'https://huggingface.co/datasets/example-org/example-data',
      record: { ...recordDataset, id: DATASET.id },
      fields: [...SHARED, ...DOWNLOADS, 'description', 'mainSize'],
    },
    {
      repo: SPACE,
      path: '/api/spaces/example-user/speech-demo',
      page: 'https://huggingface.co/spaces/example-user/speech-demo',
      record: recordSpace,
      fields: [...SHARED, 'datasets', 'models', 'runtime', 'sdk'],
    },
  ];

  describe.each(types)('of a $repo.type', ({ repo, path, page, record, fields }) => {
    it('asks for the record by its fields, so the file list stays out', async () => {
      hub.on(path, Response.json(record));
      const found = await service.getRepo(repo, ctx);
      expect(hub.requests).toHaveLength(1);
      expect(hub.requests[0]?.path).toBe(path);
      expect(paramsOf()).toEqual([]);
      expect(fieldsOf()).toEqual([...fields].sort());
      expect(found).toMatchObject({
        commit: record.sha,
        hub_url: page,
        repo_id: repo.id,
        repo_type: repo.type,
      });
      expect(found).not.toHaveProperty('requested_id');
    });

    it('keeps the record for 5 minutes', async () => {
      hub.on(path, Response.json(record), Response.json({ ...record, likes: 1 }));
      const first = await service.getRepo(repo, ctx);
      vi.advanceTimersByTime(5 * MINUTE_MS - 1);
      expect(await service.getRepo(repo, ctx)).toEqual(first);
      expect(hub.requests).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(await service.getRepo(repo, ctx)).toMatchObject({ likes: 1 });
    });

    it('sends an accepted HF_TOKEN', async () => {
      hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
      hub.on(path, Response.json(record));
      await new tokenModule.HubService(config).getRepo(repo, ctx);
      expect(trail()).toEqual([
        [WHOAMI, true],
        [path, true],
      ]);
    });

    it.each([
      ['that is private', { private: true }],
      ['without the flag', { private: undefined }],
    ])(
      'is repo_not_found for a repository %s, which only the token could read',
      async (_case, flag) => {
        const tokenService = new tokenModule.HubService(config);
        hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
        hub.on(path, Response.json({ ...record, ...flag }), new Response('', { status: 401 }));
        expect(await rejectionOf(tokenService.getRepo(repo, ctx))).toMatchObject({
          code: JsonRpcErrorCode.NotFound,
          data: { reason: 'repo_not_found' },
        });
        expect(trail()).toEqual([
          [WHOAMI, true],
          [path, true],
          [path, false],
        ]);

        // The private record was not kept: the next read asks again, without the token.
        hub.on(path, new Response('', { status: 401 }));
        expect(await rejectionOf(tokenService.getRepo(repo, ctx))).toMatchObject({
          data: { reason: 'repo_not_found' },
        });
        expect(trail().at(-1)).toEqual([path, false]);
      },
    );
  });

  it.each<[string, RepoRef, string, string, object, string]>([
    [
      'an old ID without a namespace',
      { type: 'model', id: 'gpt2' },
      '/api/models/gpt2',
      '/api/models/openai-community/gpt2',
      recordModel,
      'openai-community/gpt2',
    ],
    [
      'the wrong case',
      { type: 'dataset', id: 'Example-Org/Example-Data' },
      '/api/datasets/Example-Org/Example-Data',
      '/api/datasets/example-org/example-data',
      recordDataset,
      'example-org/example-data',
    ],
  ])(
    'returns the current ID beside the one asked for: %s',
    async (_case, repo, from, to, record, id) => {
      hub.on(from, redirectTo(to));
      hub.on(to, Response.json(record));
      const found = await service.getRepo(repo, ctx);
      expect(found).toMatchObject({ repo_id: id, requested_id: repo.id });
      expect(found.hub_url).toBe(
        `https://huggingface.co/${repo.type === 'dataset' ? 'datasets/' : ''}${id}`,
      );
    },
  );
});

describe('checkRepoId', () => {
  const path = '/api/models/example-org/example-model';

  it('is exact for the current ID, and shares the record with getRepo', async () => {
    hub.on(path, Response.json({ ...recordModel, id: MODEL.id }));
    expect(await service.checkRepoId(MODEL, ctx)).toEqual({ status: 'exact', sent: MODEL.id });
    await service.getRepo(MODEL, ctx);
    expect(hub.requests).toHaveLength(1);
  });

  it.each<[string, RepoRef, string, string]>([
    ['former model ID', { type: 'model', id: 'gpt2' }, 'models', 'openai-community/gpt2'],
    ['re-cased dataset ID', { type: 'dataset', id: 'A/Data' }, 'datasets', 'a/data'],
    ['former Space ID', { type: 'space', id: 'a/demo' }, 'spaces', 'b/demo'],
  ])('gives the current ID of a %s', async (_case, repo, collection, current) => {
    hub.on(`/api/${collection}/${repo.id}`, redirectTo(`/api/${collection}/${current}`));
    hub.on(`/api/${collection}/${current}`, Response.json({ id: current }));
    expect(await service.checkRepoId(repo, ctx)).toEqual({
      status: 'other',
      sent: repo.id,
      current,
    });
  });

  it.each([
    ['missing', () => recorded('repoNotFound')],
    [
      'disabled',
      () =>
        new Response('', {
          status: 403,
          headers: { 'x-error-message': 'Access to this resource is disabled.' },
        }),
    ],
  ])('is %s when the Hub says so, and asks again after a minute', async (status, reply) => {
    hub.on(path, reply(), reply());
    expect(await service.checkRepoId(MODEL, ctx)).toEqual({ status, sent: MODEL.id });
    vi.advanceTimersByTime(MINUTE_MS - 1);
    await service.checkRepoId(MODEL, ctx);
    expect(hub.requests).toHaveLength(1);
    vi.advanceTimersByTime(1);
    await service.checkRepoId(MODEL, ctx);
    expect(hub.requests).toHaveLength(2);
  });

  it('throws a failure that says nothing about the ID', async () => {
    hub.on(path, new Response('', { status: 403 }));
    expect(await rejectionOf(service.checkRepoId(MODEL, ctx))).toMatchObject({
      code: JsonRpcErrorCode.Forbidden,
    });
  });
});

describe('checkAccount', () => {
  const ORGANIZATION = '/api/organizations/example/overview';
  const USER = '/api/users/example/overview';
  const EXACT = { status: 'exact', sent: 'example' };
  const paths = () => hub.requests.map((request) => request.path);

  it('asks for an organization, and keeps its name for 5 minutes', async () => {
    const reply = () => Response.json({ name: 'example', fullname: 'Example, Inc.' });
    hub.on(ORGANIZATION, reply(), reply());
    expect(await service.checkAccount('example', ctx)).toEqual(EXACT);
    vi.advanceTimersByTime(5 * MINUTE_MS - 1);
    expect(await service.checkAccount('example', ctx)).toEqual(EXACT);
    expect(urls()).toEqual([`https://huggingface.co${ORGANIZATION}`]);
    // The check made last is good for a minute more.
    vi.advanceTimersByTime(MINUTE_MS);
    await service.checkAccount('example', ctx);
    expect(hub.requests).toHaveLength(2);
  });

  it('gives the name an organization has when the case differs', async () => {
    hub.on(ORGANIZATION, Response.json({ name: 'Example' }));
    expect(await service.checkAccount('example', ctx)).toEqual({
      status: 'other',
      sent: 'example',
      current: 'Example',
    });
  });

  it('asks for a user when there is no such organization, and then keeps that', async () => {
    hub.on(ORGANIZATION, recorded('organizationNotFound'));
    hub.on(USER, Response.json({ user: 'example', type: 'user' }));
    expect(await service.checkAccount('example', ctx)).toEqual(EXACT);
    expect(await service.checkAccount('example', ctx)).toEqual(EXACT);
    expect(paths()).toEqual([ORGANIZATION, USER]);
  });

  it('gives the name a user has when the case differs, with three requests', async () => {
    hub.on(ORGANIZATION, recorded('organizationNotFound'));
    hub.on(USER, redirectTo('/api/users/Example/overview'));
    hub.on('/api/users/Example/overview', Response.json({ user: 'Example' }));
    expect(await service.checkAccount('example', ctx)).toMatchObject({
      status: 'other',
      current: 'Example',
    });
    expect(hub.requests).toHaveLength(3);
  });

  it('is missing only when neither exists, and asks again after a minute', async () => {
    const replies = () => [recorded('organizationNotFound'), recorded('userNotFound')] as const;
    for (const [organization, user] of [replies(), replies()]) {
      hub.on(ORGANIZATION, organization);
      hub.on(USER, user);
      expect(await service.checkAccount('example', ctx)).toEqual({
        status: 'missing',
        sent: 'example',
      });
      vi.advanceTimersByTime(MINUTE_MS);
    }
    expect(paths()).toEqual([ORGANIZATION, USER, ORGANIZATION, USER]);
  });

  it('throws when the organization cannot be read, without asking for a user', async () => {
    hub.on(ORGANIZATION, new Response('', { status: 403 }));
    expect(await rejectionOf(service.checkAccount('example', ctx))).toMatchObject({
      code: JsonRpcErrorCode.Forbidden,
    });
    expect(paths()).toEqual([ORGANIZATION]);
  });

  it.each<[string, () => Response, JsonRpcErrorCode]>([
    ['is refused', () => new Response('', { status: 401 }), JsonRpcErrorCode.Unauthorized],
    ['has no name', () => Response.json({ name: 'Example' }), JsonRpcErrorCode.ServiceUnavailable],
  ])('throws when there is no organization and the user %s', async (_case, reply, code) => {
    hub.on(ORGANIZATION, recorded('organizationNotFound'));
    hub.on(USER, reply());
    expect(await rejectionOf(service.checkAccount('example', ctx))).toMatchObject({ code });
  });

  it('keeps repository counts from an organization overview and reuses one lookup across cases', async () => {
    hub.on(
      '/api/organizations/ExampleOrg/overview',
      Response.json({ name: 'ExampleOrg', numModels: 0, numDatasets: 0, numSpaces: 1 }),
    );
    const counts = { model: 0, dataset: 0, space: 1 };
    expect(await service.checkAccount('ExampleOrg', ctx)).toEqual({
      status: 'exact',
      sent: 'ExampleOrg',
      counts,
    });
    expect(await service.checkAccount('exampleorg', ctx)).toEqual({
      status: 'other',
      sent: 'exampleorg',
      current: 'ExampleOrg',
      counts,
    });
    expect(await service.checkAccount('ExampleOrg', ctx)).toEqual({
      status: 'exact',
      sent: 'ExampleOrg',
      counts,
    });
    expect(hub.requests).toHaveLength(1);
  });

  it('keeps repository counts from a user overview, across redirects too', async () => {
    hub.on(ORGANIZATION, recorded('organizationNotFound'));
    hub.on(USER, redirectTo('/api/users/Example/overview'));
    hub.on(
      '/api/users/Example/overview',
      Response.json({ user: 'Example', numModels: 0, numDatasets: 2, numSpaces: 0 }),
    );
    expect(await service.checkAccount('example', ctx)).toEqual({
      status: 'other',
      sent: 'example',
      current: 'Example',
      counts: { model: 0, dataset: 2, space: 0 },
    });
    expect(await service.checkAccount('Example', ctx)).toEqual({
      status: 'exact',
      sent: 'Example',
      counts: { model: 0, dataset: 2, space: 0 },
    });
    expect(hub.requests).toHaveLength(3);
  });

  it('drops absent or malformed counts and omits counts when none are valid', async () => {
    hub.on(
      '/api/organizations/partial/overview',
      Response.json({ name: 'partial', numModels: 0, numDatasets: null, numSpaces: '1' }),
    );
    hub.on(
      '/api/organizations/malformed/overview',
      Response.json({ name: 'malformed', numModels: -1, numDatasets: 1.5, numSpaces: null }),
    );
    expect(await service.checkAccount('partial', ctx)).toEqual({
      status: 'exact',
      sent: 'partial',
      counts: { model: 0 },
    });
    const malformed = await service.checkAccount('malformed', ctx);
    expect(malformed).toEqual({ status: 'exact', sent: 'malformed' });
    expect(malformed).not.toHaveProperty('counts');
  });
});

describe('getSecurityScan', () => {
  const path = '/api/models/example-org/example-model/scan';

  it('reads the scan of a repository and keeps it for 5 minutes', async () => {
    hub.on(
      path,
      Response.json(scanFlagged),
      Response.json({ filesWithIssues: [], scansDone: true }),
    );
    const first = await service.getSecurityScan(MODEL, ctx);
    expect(first).toEqual({
      flagged_files: [{ level: 'unsafe', path: 'pytorch_model.bin' }],
      scan_complete: true,
    });
    expect(urls()).toEqual([`https://huggingface.co${path}`]);

    vi.advanceTimersByTime(5 * MINUTE_MS - 1);
    expect(await service.getSecurityScan(MODEL, ctx)).toEqual(first);
    vi.advanceTimersByTime(1);
    expect(await service.getSecurityScan(MODEL, ctx)).toEqual({
      flagged_files: [],
      scan_complete: true,
    });
  });

  it('fails on a changed answer instead of reading it as a clean scan', async () => {
    hub.on(path, Response.json({}));
    expect(await rejectionOf(service.getSecurityScan(MODEL, ctx))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
  });
});

describe('getModelEvaluation', () => {
  const path = '/api/models/example-org/example-model';

  it('asks for the results alone and keeps them for 5 minutes', async () => {
    hub.on(path, Response.json(evaluationModel), Response.json({ id: MODEL.id }));
    const first = await service.getModelEvaluation(MODEL.id, ctx);
    expect(first).toMatchObject({ results: { length: 3 }, unreadableFiles: 1 });
    expect(fieldsOf()).toEqual(['evalResults']);
    expect(paramsOf()).toEqual([]);

    vi.advanceTimersByTime(5 * MINUTE_MS - 1);
    expect(await service.getModelEvaluation(MODEL.id, ctx)).toEqual(first);
    vi.advanceTimersByTime(1);
    expect(await service.getModelEvaluation(MODEL.id, ctx)).toEqual({
      results: [],
      unreadableFiles: 0,
    });
  });

  it('is kept apart from the record at the same address', async () => {
    hub.on(path, Response.json(recordModel), Response.json(evaluationModel));
    await service.getRepo(MODEL, ctx);
    const { results } = await service.getModelEvaluation(MODEL.id, ctx);
    expect(results).toHaveLength(3);
  });

  it('follows a former ID', async () => {
    hub.on('/api/models/gpt2', redirectTo(`${path}?expand[]=evalResults`));
    hub.on(path, Response.json(evaluationModel));
    const { results } = await service.getModelEvaluation('gpt2', ctx);
    expect(results).toHaveLength(3);
  });

  it('fails on a changed answer instead of reading it as a model without results', async () => {
    hub.on(path, Response.json({}));
    expect(await rejectionOf(service.getModelEvaluation(MODEL.id, ctx))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
  });
});

describe('getLeaderboard', () => {
  const path = '/api/datasets/example-org/example-data/leaderboard';

  it('asks for every model, and names a task only when it is given one', async () => {
    hub.on(path, Response.json(leaderboard), Response.json([]));
    const { rows } = await service.getLeaderboard(DATASET.id, undefined, ctx);
    expect(rows.map(({ rank }) => rank)).toEqual([1, 2, 3]);
    expect(await service.getLeaderboard(DATASET.id, 'main', ctx)).toEqual({ rows: [] });
    expect(paramsOf(0)).toEqual(['base_model=false']);
    expect(paramsOf(1)).toEqual(['base_model=false', 'task_id=main']);
  });

  it.each([
    ['swe_bench_%_resolved', 'swe_bench_%25_resolved'],
    ['v2_3/overall', 'v2_3%2Foverall'],
    ['a&base_model=true', 'a%26base_model%3Dtrue'],
    ['a+b #1', 'a%2Bb+%231'],
    ['é 😀', '%C3%A9+%F0%9F%98%80'],
  ])('sends the task %s as one encoded value', async (task, encoded) => {
    hub.on(path, Response.json([]));
    await service.getLeaderboard(DATASET.id, task, ctx);
    expect(urls()).toEqual([`https://huggingface.co${path}?base_model=false&task_id=${encoded}`]);
    expect(hub.requests[0]?.query).toContainEqual(['task_id', task]);
  });

  it('keeps each task for 5 minutes', async () => {
    hub.on(path, Response.json([]), Response.json([]), Response.json(leaderboard));
    const read = (task?: string) => service.getLeaderboard(DATASET.id, task, ctx);
    await read();
    await read('main');
    vi.advanceTimersByTime(5 * MINUTE_MS - 1);
    await read();
    await read('main');
    expect(hub.requests).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect((await read()).rows).toHaveLength(3);
  });

  it('follows a former ID', async () => {
    hub.on(
      '/api/datasets/former-org/example-data/leaderboard',
      redirectTo(`${path}?base_model=false`),
    );
    hub.on(path, Response.json(leaderboard));
    const { rows } = await service.getLeaderboard('former-org/example-data', undefined, ctx);
    expect(rows).toHaveLength(3);
  });

  it('fails on a changed answer instead of reading it as an empty leaderboard', async () => {
    hub.on(path, Response.json({ rows: [] }));
    expect(await rejectionOf(service.getLeaderboard(DATASET.id, undefined, ctx))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
  });
});

describe('readTextFile', () => {
  const read = (repo: RepoRef, path: string, revision = 'main') =>
    service.readTextFile(repo, { path, revision }, ctx);

  it.each<[string, RepoRef, string, string, string]>([
    [
      'a model, whose address names no type',
      MODEL,
      'config.json',
      'main',
      '/example-org/example-model/raw/main/config.json',
    ],
    [
      'a dataset',
      DATASET,
      'data/info.json',
      'v1.0',
      '/datasets/example-org/example-data/raw/v1.0/data/info.json',
    ],
    ['a Space', SPACE, 'app.py', 'main', '/spaces/example-user/speech-demo/raw/main/app.py'],
    [
      'a legacy ID',
      { type: 'model', id: 'gpt2' },
      'config.json',
      'main',
      '/gpt2/raw/main/config.json',
    ],
    [
      'a revision with slashes, as one segment',
      DATASET,
      'README.md',
      'refs/convert/parquet',
      '/datasets/example-org/example-data/raw/refs%2Fconvert%2Fparquet/README.md',
    ],
    [
      'a path with characters that mean something in a URL',
      MODEL,
      'a b/50%#?.txt',
      'main',
      '/example-org/example-model/raw/main/a%20b/50%25%23%3F.txt',
    ],
  ])('reads from %s', async (_case, repo, path, revision, address) => {
    hub.on(address, file('text'));
    expect(await read(repo, path, revision)).toEqual({
      address: { repo_id: repo.id },
      commit: COMMIT,
      content: { kind: 'text', text: 'text' },
      sizeBytes: 4,
    });
    expect(urls()).toEqual([`https://huggingface.co${address}`]);
    expect(hub.requests[0]?.headers.get('accept')).toBe('text/plain');
  });

  const path = '/example-org/example-model/raw/main/config.json';

  it('normalizes line endings and reports the bytes the Hub sent', async () => {
    hub.on(path, file('a\r\nb\r'));
    expect(await read(MODEL, 'config.json')).toMatchObject({
      content: { kind: 'text', text: 'a\nb\n' },
      sizeBytes: 5,
    });
  });

  it('says when a body is binary, and resolves LFS files up to 16 MiB while flagging larger ones', async () => {
    const sha256 = 'ab'.repeat(32);
    const resolvePath = `/example-org/example-model/resolve/${COMMIT}/config.json`;
    const cdnUrl =
      'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/00112233445566778899aabbccddeeff?Expires=1798868013&Signature=fake';
    const cdnBase = cdnUrl.split('?')[0] ?? cdnUrl;
    const csv = 'interaction_type,pct\r\ndirective,22.5\r\n';
    const csvBytes = new TextEncoder().encode(csv).byteLength;

    hub.on(
      path,
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${csvBytes}\n`),
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize 1617824864\n`),
      file(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0])),
    );
    hub.on(
      resolvePath,
      new Response(null, {
        status: 302,
        headers: {
          location: cdnUrl,
          'x-repo-commit': COMMIT,
          'x-linked-size': String(csvBytes),
          'x-linked-etag': `"${sha256}"`,
        },
      }),
    );
    hub.on(cdnBase, new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8' } }));

    // LFS text ≤ 16 MiB resolves via /resolve/<commit>/... -> CDN and caches for 5 min.
    const lfsText = await read(MODEL, 'config.json');
    expect(lfsText).toEqual({
      address: { repo_id: MODEL.id },
      commit: COMMIT,
      content: { kind: 'text', text: 'interaction_type,pct\ndirective,22.5\n' },
      sizeBytes: csvBytes,
    });
    expect(await read(MODEL, 'config.json')).toEqual(lfsText);
    expect(hub.requests).toHaveLength(3);

    // LFS > 16 MiB returns too_large in 1 request without calling /resolve/.
    vi.advanceTimersByTime(5 * MINUTE_MS);
    const lfsTooLarge = await read(MODEL, 'config.json');
    expect(lfsTooLarge).toEqual({
      address: { repo_id: MODEL.id },
      commit: COMMIT,
      content: { kind: 'too_large', sha256, sizeBytes: 1_617_824_864 },
      sizeBytes: 1_617_824_864,
    });
    expect(hub.requests).toHaveLength(4);

    // Regular binary still returns binary.
    vi.advanceTimersByTime(5 * MINUTE_MS);
    expect((await read(MODEL, 'config.json')).content).toEqual({ kind: 'binary' });
  });

  it('resolves LFS binary files up to 16 MiB as binary with the resolved byte size', async () => {
    const sha256 = '9922e8996d0c7e24c7f4e7a5d9c5b7303549f4ee94de0f1138b103014b51be13';
    const rawPath = '/example-org/example-model/raw/main/pytorch_model.bin';
    const resolvePath = `/example-org/example-model/resolve/${COMMIT}/pytorch_model.bin`;
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/tiny-bin';
    const binary = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff]);
    hub.on(
      rawPath,
      file(
        `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${binary.byteLength}\n`,
      ),
    );
    hub.on(
      resolvePath,
      new Response(null, {
        status: 302,
        headers: { location: `${cdnBase}?sig=1`, 'x-repo-commit': COMMIT },
      }),
    );
    hub.on(
      cdnBase,
      new Response(binary, { headers: { 'content-type': 'application/octet-stream' } }),
    );
    const result = await read(MODEL, 'pytorch_model.bin');
    expect(result).toEqual({
      address: { repo_id: MODEL.id },
      commit: COMMIT,
      content: { kind: 'binary' },
      sizeBytes: binary.byteLength,
    });
    // Cached: second call sends 0 requests.
    expect(await read(MODEL, 'pytorch_model.bin')).toEqual(result);
    expect(hub.requests).toHaveLength(3);
  });

  it('resolves an LFS file in a renamed repository using the current ID and preserves requested_id and commit', async () => {
    const sha256 = '248dfc3911869ec493c76e65bf2fcf7f615828b0254c12b473182f0f81d3a707';
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/renamed/vocab';
    hub.on('/gpt2/raw/main/vocab.txt', redirectTo('/openai-community/gpt2/raw/main/vocab.txt'));
    hub.on(
      '/openai-community/gpt2/raw/main/vocab.txt',
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize 5\n`),
    );
    hub.on(
      `/openai-community/gpt2/resolve/${COMMIT}/vocab.txt`,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.on(cdnBase, new Response('hello'));

    const result = await read({ type: 'model', id: 'gpt2' }, 'vocab.txt');
    expect(result).toEqual({
      address: { repo_id: 'openai-community/gpt2', requested_id: 'gpt2' },
      commit: COMMIT,
      content: { kind: 'text', text: 'hello' },
      sizeBytes: 5,
    });
    expect(hub.requests.map(({ url }) => url)).toEqual([
      'https://huggingface.co/gpt2/raw/main/vocab.txt',
      'https://huggingface.co/openai-community/gpt2/raw/main/vocab.txt',
      `https://huggingface.co/openai-community/gpt2/resolve/${COMMIT}/vocab.txt`,
      `${cdnBase}?sig=1`,
    ]);
  });

  it('returns literal LFS pointer text stored inside LFS without recursing', async () => {
    const outerSha = 'aa'.repeat(32);
    const innerPointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'bb'.repeat(32)}\nsize 42\n`;
    const resolvePath = `/example-org/example-model/resolve/${COMMIT}/sample-pointer.txt`;
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/sample-pointer';
    hub.on(
      '/example-org/example-model/raw/main/sample-pointer.txt',
      file(
        `version https://git-lfs.github.com/spec/v1\noid sha256:${outerSha}\nsize ${innerPointer.length}\n`,
      ),
    );
    hub.on(
      resolvePath,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.on(cdnBase, new Response(innerPointer));

    const result = await read(MODEL, 'sample-pointer.txt');
    expect(result).toEqual({
      address: { repo_id: MODEL.id },
      commit: COMMIT,
      content: { kind: 'text', text: innerPointer },
      sizeBytes: innerPointer.length,
    });
    expect(hub.requests).toHaveLength(3);
  });

  it('enforces the 16 MiB boundary on LFS pointers (accepts 16 MiB, rejects 16 MiB + 1)', async () => {
    const sha256 = 'cc'.repeat(32);
    const maxBytes = 16 * 1024 * 1024;
    const exactRaw = '/example-org/example-model/raw/main/exact.txt';
    const exactResolve = `/example-org/example-model/resolve/${COMMIT}/exact.txt`;
    const exactCdn = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/exact';
    hub.on(
      exactRaw,
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${maxBytes}\n`),
    );
    hub.on(
      exactResolve,
      new Response(null, { status: 302, headers: { location: `${exactCdn}?sig=1` } }),
    );
    hub.on(exactCdn, new Response('a'.repeat(16)));
    expect((await read(MODEL, 'exact.txt')).content).toEqual({
      kind: 'text',
      text: 'a'.repeat(16),
    });

    const overRaw = '/example-org/example-model/raw/main/over.txt';
    hub.on(
      overRaw,
      file(
        `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${maxBytes + 1}\n`,
      ),
    );
    expect((await read(MODEL, 'over.txt')).content).toEqual({
      kind: 'too_large',
      sha256,
      sizeBytes: maxBytes + 1,
    });
    expect(hub.requests).toHaveLength(4);
  });

  it('fails with non-retryable ServiceUnavailable when a resolved LFS stream exceeds 16 MiB', async () => {
    const sha256 = 'dd'.repeat(32);
    const rawPath = '/example-org/example-model/raw/main/deceptive.txt';
    const resolvePath = `/example-org/example-model/resolve/${COMMIT}/deceptive.txt`;
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/deceptive';
    hub.on(
      rawPath,
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize 100\n`),
    );
    hub.on(
      resolvePath,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.on(cdnBase, () => {
      let sent = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (sent < 16) controller.enqueue(new Uint8Array(1024 * 1024));
            else if (sent === 16) controller.enqueue(new Uint8Array(1));
            else controller.close();
            sent += 1;
          },
        }),
      );
    });
    expect(await rejectionOf(read(MODEL, 'deceptive.txt'))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(hub.requests).toHaveLength(3);
  });

  it('keeps a file for 5 minutes, each revision on its own', async () => {
    hub.on(path, file('first'), file('later'));
    hub.on('/example-org/example-model/raw/v2/config.json', file('v2'));
    const first = await read(MODEL, 'config.json');
    expect((await read(MODEL, 'config.json', 'v2')).content).toMatchObject({ text: 'v2' });

    vi.advanceTimersByTime(5 * MINUTE_MS - 1);
    expect(await read(MODEL, 'config.json')).toEqual(first);
    expect(hub.requests).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect((await read(MODEL, 'config.json')).content).toMatchObject({ text: 'later' });
  });

  it('returns the current ID of a renamed repository', async () => {
    hub.on('/gpt2/raw/main/config.json', redirectTo('/openai-community/gpt2/raw/main/config.json'));
    hub.on('/openai-community/gpt2/raw/main/config.json', file('{}'));
    expect((await read({ type: 'model', id: 'gpt2' }, 'config.json')).address).toEqual({
      repo_id: 'openai-community/gpt2',
      requested_id: 'gpt2',
    });
  });

  it('fails when the Hub does not name the commit', async () => {
    hub.on(path, new Response('{}'));
    expect(await rejectionOf(read(MODEL, 'config.json'))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
    expect(hub.requests).toHaveLength(1);
  });

  it('is path_not_found for a folder or a missing file, and asks again next time', async () => {
    hub.on(path, recorded('entryNotFoundFile'), file('{}'));
    expect(await rejectionOf(read(MODEL, 'config.json'))).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'path_not_found' },
    });
    expect((await read(MODEL, 'config.json')).content).toMatchObject({ text: '{}' });
  });

  it.each(['LICENSE', 'docs/README.md', 'readme.md'])(
    'is repo_gated for %s in a gated repository, with no second request',
    async (name) => {
      hub.on(`/example-org/example-model/raw/main/${name}`, recorded('gatedFile'));
      expect(await rejectionOf(read(MODEL, name))).toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        data: { reason: 'repo_gated' },
      });
      expect(hub.requests).toHaveLength(1);
    },
  );
});

describe('readCard', () => {
  const RAW = '/example-org/example-model/raw/main/README.md';
  const RESOLVE = '/example-org/example-model/resolve/main/README.md';

  it('reads README.md with one request', async () => {
    const card = readCard('long');
    hub.on(RAW, file(card));
    expect(await service.readCard(MODEL, 'main', ctx)).toEqual({
      address: { repo_id: MODEL.id },
      commit: COMMIT,
      content: { kind: 'text', text: card },
      sizeBytes: new TextEncoder().encode(card).byteLength,
    });
    expect(urls()).toEqual([`https://huggingface.co${RAW}`]);
  });

  it('shares its copy with readTextFile', async () => {
    hub.on(RAW, file('card'));
    const card = await service.readCard(MODEL, 'main', ctx);
    expect(await service.readTextFile(MODEL, { path: 'README.md', revision: 'main' }, ctx)).toEqual(
      card,
    );
    expect(hub.requests).toHaveLength(1);
  });

  it('is undefined when there is no README', async () => {
    hub.on(RAW, recorded('entryNotFoundFile'));
    expect(await service.readCard(MODEL, 'main', ctx)).toBeUndefined();
  });

  it.each([
    ['a missing repository', recorded('repoNotFound'), 'repo_not_found'],
    ['a missing revision', recorded('revisionNotFoundFile'), 'revision_not_found'],
  ])('fails for %s', async (_case, reply, reason) => {
    hub.on(RAW, reply);
    expect(await rejectionOf(service.readCard(MODEL, 'main', ctx))).toMatchObject({
      data: { reason },
    });
  });

  describe('of a gated repository', () => {
    it.each([401, 403])('is read at /resolve/ after a %i, and kept', async (status) => {
      hub.on(RAW, new Response('', { status, headers: { 'x-error-code': 'GatedRepo' } }));
      hub.on(RESOLVE, file('gated card'));
      const card = await service.readCard(MODEL, 'main', ctx);
      expect(card).toEqual({
        address: { repo_id: MODEL.id },
        commit: COMMIT,
        content: { kind: 'text', text: 'gated card' },
        sizeBytes: 10,
      });
      expect(await service.readCard(MODEL, 'main', ctx)).toEqual(card);
      expect(hub.requests.map(({ path }) => path)).toEqual([RAW, RESOLVE]);
    });

    it.each<[RepoRef, string]>([
      [DATASET, '/datasets/example-org/example-data'],
      [SPACE, '/spaces/example-user/speech-demo'],
    ])('keeps the type prefix and the revision: $type', async (repo, prefix) => {
      hub.on(`${prefix}/raw/refs%2Fpr%2F1/README.md`, recorded('gatedFile'));
      hub.on(`${prefix}/resolve/refs%2Fpr%2F1/README.md`, file('gated card'));
      expect(await service.readCard(repo, 'refs/pr/1', ctx)).toMatchObject({
        content: { text: 'gated card' },
      });
    });

    it('is read the same way by readTextFile', async () => {
      hub.on(RAW, recorded('gatedFile'));
      hub.on(RESOLVE, file('gated card'));
      expect(
        await service.readTextFile(MODEL, { path: 'README.md', revision: 'main' }, ctx),
      ).toMatchObject({ content: { text: 'gated card' } });
    });

    it('is undefined when /resolve/ has none', async () => {
      hub.on(RAW, recorded('gatedFile'));
      hub.on(RESOLVE, recorded('entryNotFoundFile'));
      expect(await service.readCard(MODEL, 'main', ctx)).toBeUndefined();
    });

    it('is repo_gated when /resolve/ refuses too, without a third request', async () => {
      hub.on(RAW, recorded('gatedFile'));
      hub.on(RESOLVE, recorded('gatedFile'));
      expect(await rejectionOf(service.readCard(MODEL, 'main', ctx))).toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        data: { reason: 'repo_gated' },
      });
    });

    it('reads a gated README stored in LFS via /resolve/ and preserves x-repo-commit from the Hub hop', async () => {
      const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/gated/readme';
      hub.on(RAW, recorded('gatedFile'));
      hub.on(
        RESOLVE,
        new Response(null, {
          status: 302,
          headers: {
            location: `${cdnBase}?sig=1`,
            'x-repo-commit': COMMIT,
            'x-linked-size': '14',
          },
        }),
      );
      hub.on(cdnBase, new Response('# Gated LFS\r\n'));
      expect(await service.readCard(MODEL, 'main', ctx)).toEqual({
        address: { repo_id: MODEL.id },
        commit: COMMIT,
        content: { kind: 'text', text: '# Gated LFS\n' },
        sizeBytes: 13,
      });
      expect(hub.requests).toHaveLength(3);
    });

    it('preserves the redirected repo_id on a gated README stored in LFS for a renamed repository', async () => {
      const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/gated/renamed-readme';
      const renamedResolve = '/new-org/renamed-model/resolve/main/README.md';
      hub.on(RAW, recorded('gatedFile'));
      hub.on(RESOLVE, redirectTo(renamedResolve));
      hub.on(
        renamedResolve,
        new Response(null, {
          status: 302,
          headers: {
            location: `${cdnBase}?sig=1`,
            'x-repo-commit': COMMIT,
            'x-linked-size': '14',
          },
        }),
      );
      hub.on(cdnBase, new Response('# Gated LFS\r\n'));
      expect(await service.readCard(MODEL, 'main', ctx)).toEqual({
        address: { repo_id: 'new-org/renamed-model', requested_id: MODEL.id },
        commit: COMMIT,
        content: { kind: 'text', text: '# Gated LFS\n' },
        sizeBytes: 13,
      });
      expect(hub.requests).toHaveLength(4);
    });

    it('returns too_large without hitting storage when a gated README /resolve/ declares x-linked-size over 16 MiB', async () => {
      const sha256 = 'ee'.repeat(32);
      const big = 16 * 1024 * 1024 + 1;
      hub.on(RAW, recorded('gatedFile'));
      hub.on(
        RESOLVE,
        new Response(null, {
          status: 302,
          headers: {
            location: 'https://us.aws.cdn.hf.co/xet-bridge-us/gated/huge-readme?sig=1',
            'x-repo-commit': COMMIT,
            'x-linked-size': String(big),
            'x-linked-etag': `"${sha256}"`,
          },
        }),
      );
      expect(await service.readCard(MODEL, 'main', ctx)).toEqual({
        address: { repo_id: MODEL.id },
        commit: COMMIT,
        content: { kind: 'too_large', sha256, sizeBytes: big },
        sizeBytes: big,
      });
      expect(hub.requests).toHaveLength(2);
    });
  });
});

describe('listTree', () => {
  const ROOT = '/api/models/example-org/example-model/tree/main';
  const page = { includeLastCommit: false, limit: 25, recursive: false, revision: 'main' };

  it('lists the root without naming a folder', async () => {
    hub.on(ROOT, Response.json(tree));
    const listing = await service.listTree(MODEL, page, ctx);
    expect(urls()).toEqual([`https://huggingface.co${ROOT}?limit=25`]);
    expect(listing.address).toEqual({ repo_id: MODEL.id });
    expect(listing).not.toHaveProperty('hubCursor');
    expect(listing.entries).toHaveLength(6);
    expect(listing.entries.at(-1)).toEqual({
      git_oid: 'a4e26e69370f72c43e5b5f53879919c86bcd6822',
      path: 'unet/diffusion_model.safetensors',
      sha256: '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
      size_bytes: 6_938_078_334,
      type: 'file',
    });
  });

  it.each<[string, RepoRef, object, string, string[]]>([
    ['a folder below another', MODEL, { path: 'unet/a b' }, `${ROOT}/unet/a%20b`, ['limit=25']],
    [
      'a revision with slashes',
      DATASET,
      { revision: 'refs/convert/parquet' },
      '/api/datasets/example-org/example-data/tree/refs%2Fconvert%2Fparquet',
      ['limit=25'],
    ],
    [
      'the whole tree of a Space',
      SPACE,
      { recursive: true },
      '/api/spaces/example-user/speech-demo/tree/main',
      ['limit=25', 'recursive=true'],
    ],
    [
      'entries with their last commit',
      MODEL,
      { includeLastCommit: true, limit: 100 },
      ROOT,
      ['expand=true', 'limit=100'],
    ],
  ])('lists %s', async (_case, repo, query, path, params) => {
    hub.on(path, Response.json([]));
    expect(await service.listTree(repo, { ...page, ...query }, ctx)).toEqual({
      address: { repo_id: repo.id },
      entries: [],
    });
    expect(hub.requests[0]?.path).toBe(path);
    expect(paramsOf()).toEqual(params);
  });

  it('continues with the cursor of a recorded Link header', async () => {
    hub.on(
      `${ROOT}/unet`,
      Response.json(tree.slice(0, 2), { headers: successHeaders.treePage.headers }),
      Response.json(tree.slice(2)),
    );
    const query = { ...page, limit: 2, path: 'unet', recursive: true };
    const first = await service.listTree(MODEL, query, ctx);
    expect(first.hubCursor).toBe(TREE_CURSOR);
    const second = await service.listTree(MODEL, { ...query, hubCursor: first.hubCursor }, ctx);
    expect(second.entries.map(({ path }) => path)).toEqual(tree.slice(2).map(({ path }) => path));
    expect(second).not.toHaveProperty('hubCursor');
    expect(paramsOf(0)).toEqual(['limit=2', 'recursive=true']);
    expect(paramsOf(1)).toEqual([`cursor=${TREE_CURSOR}`, 'limit=2', 'recursive=true']);
  });

  it('is invalid_cursor when the Hub refuses the cursor', async () => {
    hub.on(ROOT, recorded('treeCursorOfAnotherRepo'));
    expect(
      await rejectionOf(service.listTree(MODEL, { ...page, hubCursor: 'abc' }, ctx)),
    ).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_cursor' },
    });
  });

  it('returns the current ID of a renamed repository', async () => {
    hub.on('/api/models/gpt2/tree/main', redirectTo('/api/models/openai-community/gpt2/tree/main'));
    hub.on('/api/models/openai-community/gpt2/tree/main', Response.json([]));
    expect(await service.listTree({ type: 'model', id: 'gpt2' }, page, ctx)).toEqual({
      address: { repo_id: 'openai-community/gpt2', requested_id: 'gpt2' },
      entries: [],
    });
  });

  it('keeps a page for 60 seconds, by its whole query', async () => {
    hub.on(ROOT, Response.json(tree), Response.json([]), Response.json([]));
    const first = await service.listTree(MODEL, page, ctx);
    vi.advanceTimersByTime(60 * SECOND_MS - 1);
    expect(await service.listTree(MODEL, page, ctx)).toEqual(first);
    await service.listTree(MODEL, { ...page, recursive: true }, ctx);
    expect(hub.requests).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect((await service.listTree(MODEL, page, ctx)).entries).toEqual([]);
  });
});

describe('getFolderSize', () => {
  it.each<[string, RepoRef, { path?: string; revision: string }, string]>([
    [
      'the root, without a trailing slash',
      MODEL,
      { revision: 'main' },
      '/api/models/example-org/example-model/treesize/main',
    ],
    [
      'a folder at a revision with slashes',
      DATASET,
      { path: 'data/train', revision: 'refs/pr/1' },
      '/api/datasets/example-org/example-data/treesize/refs%2Fpr%2F1/data/train',
    ],
  ])('reads the size of %s and keeps it for 60 seconds', async (_case, repo, folder, path) => {
    hub.on(path, Response.json({ path: '/', size: 7_000 }), Response.json({ size: 0 }));
    expect(await service.getFolderSize(repo, folder, ctx)).toBe(7_000);
    expect(urls()).toEqual([`https://huggingface.co${path}`]);

    vi.advanceTimersByTime(60 * SECOND_MS - 1);
    expect(await service.getFolderSize(repo, folder, ctx)).toBe(7_000);
    vi.advanceTimersByTime(1);
    expect(await service.getFolderSize(repo, folder, ctx)).toBe(0);
  });
});

describe('listRefs', () => {
  const path = '/api/datasets/example-org/example-data/refs';

  it('lists branches, then tags, then conversions, without pull requests', async () => {
    hub.on(path, Response.json(refs));
    const list = await service.listRefs(DATASET, ctx);
    expect(urls()).toEqual([`https://huggingface.co${path}`]);
    expect(list.address).toEqual({ repo_id: DATASET.id });
    expect(list.refs.map(({ kind, revision }) => [kind, revision])).toEqual([
      ['branch', 'main'],
      ['branch', 'v1.4.0'],
      ['branch', 'all_domains'],
      ['tag', 'v1.0'],
      ['tag', 'release/2024-05'],
      ['convert', 'refs/convert/parquet'],
    ]);
  });

  it('keeps the list for 60 seconds', async () => {
    hub.on(path, Response.json(refs), Response.json({}));
    await service.listRefs(DATASET, ctx);
    vi.advanceTimersByTime(60 * SECOND_MS - 1);
    expect((await service.listRefs(DATASET, ctx)).refs).toHaveLength(6);
    vi.advanceTimersByTime(1);
    expect((await service.listRefs(DATASET, ctx)).refs).toEqual([]);
  });

  it('returns the current ID of a renamed repository', async () => {
    hub.on('/api/models/gpt2/refs', redirectTo('/api/models/openai-community/gpt2/refs'));
    hub.on('/api/models/openai-community/gpt2/refs', Response.json(refs));
    expect((await service.listRefs({ type: 'model', id: 'gpt2' }, ctx)).address).toEqual({
      repo_id: 'openai-community/gpt2',
      requested_id: 'gpt2',
    });
  });

  it('is repo_gated for a gated repository', async () => {
    hub.on(path, recorded('gatedRefs'));
    expect(await rejectionOf(service.listRefs(DATASET, ctx))).toMatchObject({
      code: JsonRpcErrorCode.Forbidden,
      data: { reason: 'repo_gated' },
    });
  });
});

describe('vocabularies', () => {
  const path = '/api/models-tags-by-type';
  const licenses = () => Response.json({ license: vocabularyModels.license });

  it('reads a list once for lookups and filters, and keeps it for a day', async () => {
    hub.on(path, licenses());
    const { entries } = await service.getVocabulary('model', 'license', ctx);
    expect(entries).toHaveLength(5);
    vi.advanceTimersByTime(24 * 60 * MINUTE_MS - 1);
    expect(await service.resolveFilterValue('model', 'license', 'Apache 2.0', ctx)).toMatchObject({
      status: 'listed',
      value: 'apache-2.0',
    });
    expect(urls()).toEqual([`https://huggingface.co${path}?type=license`]);
  });

  it('lets a search go on when its list cannot be loaded', async () => {
    hub.on(path, unreachable, unreachable);
    hub.on('/api/models', Response.json(searchModels));
    const resolving = service.resolveFilterValue('model', 'license', 'mit', ctx);
    await vi.advanceTimersByTimeAsync(SECOND_MS);
    const { status, value } = await resolving;
    expect(status).toBe('unchecked');
    const { rows } = await service.searchModels({ license: value, limit: 6, sort: 'likes' }, ctx);
    expect(rows).toHaveLength(6);
    expect(paramsOf(2)).toContain('filter=license:mit');
  });
});

describe('what the cache counts', () => {
  const read = (path: string) =>
    service.readTextFile(MODEL, { path, revision: 'main' }, ctx).then(({ content }) => content);
  const addressOf = (path: string) => `/example-org/example-model/raw/main/${path}`;

  it('is two bytes for each character of a text, not the bytes the Hub sent', async () => {
    // 3.8 MB each in memory: 17 of them fit in 64 MiB and 18 do not, while the 18 responses come to 34 MB.
    const paths = Array.from({ length: 18 }, (_, index) => `part-${index}.txt`);
    for (const path of paths) {
      hub.on(addressOf(path), file('a'.repeat(1_900_000)));
      await read(path);
    }
    for (const path of paths.slice(1)) await read(path);
    expect(hub.requests).toHaveLength(18);

    hub.on(addressOf('part-0.txt'), file('read again'));
    expect(await read('part-0.txt')).toEqual({ kind: 'text', text: 'read again' });
  });

  it('is over the limit for one entry past about two million characters', async () => {
    hub.on(addressOf('long.txt'), file('a'.repeat(2_000_000)));
    await read('long.txt');
    await read('long.txt');
    expect(hub.requests).toHaveLength(1);

    hub.on(addressOf('longer.txt'), file('a'.repeat(2_100_000)), file('read again'));
    await read('longer.txt');
    expect(await read('longer.txt')).toEqual({ kind: 'text', text: 'read again' });
  });

  it('is what a response came to, so a large binary file is asked for once', async () => {
    hub.on(addressOf('model.bin'), file(new Uint8Array(5 * 1024 * 1024)));
    expect(await read('model.bin')).toEqual({ kind: 'binary' });
    expect(await read('model.bin')).toEqual({ kind: 'binary' });
    expect(hub.requests).toHaveLength(1);
  });
});

/** Every method that reads content rather than a record, with one address it reads from. */
const contentReads: [
  string,
  string,
  () => Response,
  (target: HubService, on: Context) => unknown,
][] = [
  [
    'checkAccount',
    '/api/organizations/example-org/overview',
    () => Response.json({ name: 'example-org' }),
    (target, on) => target.checkAccount('example-org', on),
  ],
  [
    'getSecurityScan',
    '/api/models/example-org/example-model/scan',
    () => Response.json(scanFlagged),
    (target, on) => target.getSecurityScan(MODEL, on),
  ],
  [
    'getModelEvaluation',
    '/api/models/example-org/example-model',
    () => Response.json(evaluationModel),
    (target, on) => target.getModelEvaluation(MODEL.id, on),
  ],
  [
    'getLeaderboard',
    '/api/datasets/example-org/example-data/leaderboard',
    () => Response.json(leaderboard),
    (target, on) => target.getLeaderboard(DATASET.id, undefined, on),
  ],
  [
    'readTextFile',
    '/example-org/example-model/raw/main/LICENSE',
    () => file('MIT'),
    (target, on) => target.readTextFile(MODEL, { path: 'LICENSE', revision: 'main' }, on),
  ],
  [
    'readCard',
    '/example-org/example-model/raw/main/README.md',
    () => file('card'),
    (target, on) => target.readCard(MODEL, 'main', on),
  ],
  [
    'listTree',
    '/api/models/example-org/example-model/tree/main',
    () => Response.json(tree),
    (target, on) =>
      target.listTree(
        MODEL,
        { includeLastCommit: false, limit: 25, recursive: false, revision: 'main' },
        on,
      ),
  ],
  [
    'getFolderSize',
    '/api/models/example-org/example-model/treesize/main',
    () => Response.json({ size: 1 }),
    (target, on) => target.getFolderSize(MODEL, { revision: 'main' }, on),
  ],
  [
    'listRefs',
    '/api/models/example-org/example-model/refs',
    () => Response.json(refs),
    (target, on) => target.listRefs(MODEL, on),
  ],
];

const vocabularyReads: typeof contentReads = [
  [
    'getVocabulary',
    '/api/models-tags-by-type',
    () => Response.json({ license: vocabularyModels.license }),
    (target, on) => target.getVocabulary('model', 'license', on),
  ],
  [
    'resolveFilterValue',
    '/api/models-tags-by-type',
    () => Response.json({ license: vocabularyModels.license }),
    (target, on) => target.resolveFilterValue('model', 'license', 'mit', on),
  ],
];

const recordReads: typeof contentReads = [
  [
    'searchModels',
    '/api/models',
    () => Response.json([]),
    (target, on) => target.searchModels({ limit: 1, sort: 'likes' }, on),
  ],
  [
    'searchDatasets',
    '/api/datasets',
    () => Response.json([]),
    (target, on) => target.searchDatasets({ limit: 1, sort: 'likes' }, on),
  ],
  [
    'searchSpaces',
    '/api/spaces',
    () => Response.json([]),
    (target, on) => target.searchSpaces({ limit: 1, sort: 'likes' }, on),
  ],
  [
    'getRepo',
    '/api/models/example-org/example-model',
    () => Response.json(recordModel),
    (target, on) => target.getRepo(MODEL, on),
  ],
  [
    'checkRepoId',
    '/api/models/example-org/example-model',
    () => Response.json(recordModel),
    (target, on) => target.checkRepoId(MODEL, on),
  ],
];

describe('a configured HF_TOKEN', () => {
  it.each([...contentReads, ...vocabularyReads])(
    'is neither sent nor checked by %s',
    async (_name, path, reply, read) => {
      hub.on(path, reply());
      await read(new tokenModule.HubService(config), ctx);
      expect(trail()).toEqual([[path, false]]);
    },
  );

  it('stays home when the README of a gated repository is read again at /resolve/', async () => {
    hub.on('/example-org/example-model/raw/main/README.md', recorded('gatedFile'));
    hub.on('/example-org/example-model/resolve/main/README.md', file('card'));
    await new tokenModule.HubService(config).readCard(MODEL, 'main', ctx);
    expect(trail().map(([, carried]) => carried)).toEqual([false, false]);
  });

  it('stays home across /raw/, /resolve/, and storage CDN when reading an LFS file', async () => {
    const sha256 = 'ff'.repeat(32);
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/token-check/data.csv';
    hub.on(
      '/example-org/example-model/raw/main/data.csv',
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize 3\n`),
    );
    hub.on(
      `/example-org/example-model/resolve/${COMMIT}/data.csv`,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.on(cdnBase, new Response('a,b'));
    await new tokenModule.HubService(config).readTextFile(
      MODEL,
      { path: 'data.csv', revision: 'main' },
      ctx,
    );
    expect(trail().map(([, carried]) => carried)).toEqual([false, false, false]);
  });
});

describe('a caller that leaves', () => {
  it.each([...recordReads, ...contentReads])(
    'stops the request of %s, and nothing is kept',
    async (_name, path, reply, read) => {
      const caller = new AbortController();
      hub.on(path, hang, reply());
      const rejection = rejectionOf(
        Promise.resolve(read(service, createMockContext({ signal: caller.signal }))),
      );
      await vi.advanceTimersByTimeAsync(0);
      caller.abort(new Error('the caller went away'));
      expect(await rejection).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      await read(service, ctx);
      expect(hub.requests).toHaveLength(2);
    },
  );
});

describe('readDatasetRows', () => {
  const VIEWER = 'https://datasets-server.huggingface.co';
  const base = { config: 'main', split: 'test', offset: 0, length: 5 };

  it('requests /rows with dataset, config, split, offset, and length and caches for 60 seconds', async () => {
    hub.on(
      `${VIEWER}/rows`,
      Response.json(viewer.rows.body, { headers: viewer.rows.headers }),
      Response.json(viewer.rowsPastEnd.body, { headers: viewer.rowsPastEnd.headers }),
    );
    const first = await service.readDatasetRows(DATASET.id, base, ctx);
    expect(first).toEqual({
      kind: 'page',
      page: {
        revision: viewer.rows.headers['x-revision'],
        partial: false,
        total_count: 1_319,
        features: [
          { name: 'question', type: { dtype: 'string', _type: 'Value' } },
          { name: 'answer', type: { dtype: 'string', _type: 'Value' } },
        ],
        rows: viewer.rows.body.rows,
      },
    });
    expect(hub.requests[0]?.path).toBe('/rows');
    expect(paramsOf()).toEqual([
      'config=main',
      `dataset=${DATASET.id}`,
      'length=5',
      'offset=0',
      'split=test',
    ]);

    vi.advanceTimersByTime(60 * SECOND_MS - 1);
    expect(await service.readDatasetRows(DATASET.id, base, ctx)).toEqual(first);
    expect(hub.requests).toHaveLength(1);

    vi.advanceTimersByTime(1);
    const refreshed = await service.readDatasetRows(DATASET.id, base, ctx);
    expect(refreshed).toMatchObject({ kind: 'page', page: { rows: [] } });
    expect(hub.requests).toHaveLength(2);
  });

  it('routes query to /search and where verbatim to /filter on the viewer-query lane', async () => {
    hub.on(
      `${VIEWER}/search`,
      Response.json(viewer.search.body, { headers: viewer.search.headers }),
    );
    hub.on(
      `${VIEWER}/filter`,
      Response.json(viewer.filter.body, { headers: viewer.filter.headers }),
    );

    const searched = await service.readDatasetRows(
      DATASET.id,
      { ...base, query: 'photosynthesis' },
      ctx,
    );
    expect(searched).toMatchObject({ kind: 'page', page: { total_count: 14 } });
    expect(hub.requests[0]?.path).toBe('/search');
    expect(paramsOf(0)).toContain('query=photosynthesis');

    const where = '"category"=\'closed_qa\'';
    const filtered = await service.readDatasetRows(DATASET.id, { ...base, where }, ctx);
    expect(filtered).toMatchObject({ kind: 'page', page: { total_count: 1_773 } });
    expect(hub.requests[1]?.path).toBe('/filter');
    expect(paramsOf(1)).toContain(`where=${where}`);
  });

  it('returns typed refusals without caching them', async () => {
    const invalid = viewer.refused.invalidWhereSyntax;
    hub.on(
      `${VIEWER}/filter`,
      Response.json(invalid.body, { headers: invalid.headers, status: invalid.status }),
      Response.json(viewer.filter.body, { headers: viewer.filter.headers }),
    );
    expect(await service.readDatasetRows(DATASET.id, { ...base, where: 'INVALID' }, ctx)).toEqual({
      kind: 'refusal',
      refusal: { code: 'InvalidParameter', why: 'invalid_parameter' },
    });
    expect(
      await service.readDatasetRows(DATASET.id, { ...base, where: 'INVALID' }, ctx),
    ).toMatchObject({ kind: 'page', page: { total_count: 1_773 } });
    expect(hub.requests).toHaveLength(2);
  });

  it('returns query_timeout on /search and /filter timeout without caching, and rethrows caller abort', async () => {
    hub.on(`${VIEWER}/filter`, hang, Response.json(viewer.filter.body));
    const pending = service.readDatasetRows(DATASET.id, { ...base, where: '"a"=1' }, ctx);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await pending).toEqual({ kind: 'query_timeout' });
    expect(
      await service.readDatasetRows(DATASET.id, { ...base, where: '"a"=1' }, ctx),
    ).toMatchObject({ kind: 'page' });

    const caller = new AbortController();
    hub.on(`${VIEWER}/search`, hang);
    const aborted = rejectionOf(
      service.readDatasetRows(
        DATASET.id,
        { ...base, query: 'abc' },
        createMockContext({ signal: caller.signal }),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    caller.abort(new Error('caller cancelled'));
    expect(await aborted).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it('defaults omitted truncated_cells on sparse rows and rejects malformed viewer payloads', async () => {
    hub.on(
      `${VIEWER}/rows`,
      Response.json({
        features: [{ name: 'a', type: { dtype: 'string', _type: 'Value' } }],
        rows: [{ row_idx: 0, row: { a: 'x' } }],
        num_rows_total: 1,
        partial: false,
      }),
      Response.json({ rows: [] }),
    );
    expect(await service.readDatasetRows(DATASET.id, base, ctx)).toEqual({
      kind: 'page',
      page: {
        partial: false,
        total_count: 1,
        features: [{ name: 'a', type: { dtype: 'string', _type: 'Value' } }],
        rows: [{ row_idx: 0, row: { a: 'x' }, truncated_cells: [] }],
      },
    });
    expect(
      await rejectionOf(service.readDatasetRows(DATASET.id, { ...base, offset: 1 }, ctx)),
    ).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable, data: { retryable: false } });
  });

  it('never checks or sends HF_TOKEN on /rows, /search, or /filter', async () => {
    const tokenService = new tokenModule.HubService(config);
    hub.on(`${VIEWER}/rows`, Response.json(viewer.rows.body));
    hub.on(`${VIEWER}/search`, Response.json(viewer.search.body));
    hub.on(`${VIEWER}/filter`, Response.json(viewer.filter.body));
    await tokenService.readDatasetRows(DATASET.id, base, ctx);
    await tokenService.readDatasetRows(DATASET.id, { ...base, query: 'q' }, ctx);
    await tokenService.readDatasetRows(DATASET.id, { ...base, where: '"a"=1' }, ctx);
    expect(trail()).toEqual([
      ['/rows', false],
      ['/search', false],
      ['/filter', false],
    ]);
  });
});

describe('the process-wide service', () => {
  it('is created once in setup and released in teardown', () => {
    const { disposeHubService, getHubService, HubService, initHubService } = keylessModule;
    expect(() => getHubService()).toThrow('initHubService');
    initHubService(config);
    const created = getHubService();
    expect(created).toBeInstanceOf(HubService);
    expect(getHubService()).toBe(created);
    disposeHubService();
    expect(() => getHubService()).toThrow('initHubService');
    // A teardown after a setup that failed has nothing to release.
    expect(() => disposeHubService()).not.toThrow();
  });

  it('takes the version it reports from the configuration', async () => {
    hub.on('/api/models', Response.json([]));
    await service.searchModels({ limit: 1, sort: 'likes' }, ctx);
    expect(hub.requests[0]?.headers.get('user-agent')).toMatch(
      /^huggingface-hub-mcp-server\/1\.2\.3 /,
    );
  });

  it('answers nothing once it is disposed, not even from memory', async () => {
    hub.on('/api/models', Response.json([]));
    const search = () => service.searchModels({ limit: 1, sort: 'likes' }, ctx);
    await search();
    service.dispose();
    expect(await rejectionOf(search())).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(hub.requests).toHaveLength(1);
  });
});
