/**
 * @fileoverview Tests for hfhub_list_files, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/list-files.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import tree from '../fixtures/huggingface-hub/tree.json' with { type: 'json' };
import gatedTree from '../fixtures/huggingface-hub/tree-gated.json' with { type: 'json' };
import commitTree from '../fixtures/huggingface-hub/tree-last-commits.json' with { type: 'json' };
import deepTree from '../fixtures/huggingface-hub/tree-recursive.json' with { type: 'json' };
import {
  type Answer,
  advertisedInput,
  callList,
  callTool,
  type Data,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  quotaSpent,
  readMarkdown,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const hub = useHub();
const importTool = () => import('@/mcp-server/tools/definitions/list-files.tool.js');
const { listFiles } = await hub.load(importTool);
const strict = await hub.load(importTool, { clampLimits: false });

const REPO = { repo_type: 'model', repo_id: 'example-org/example-model' };
const API = '/api/models/example-org/example-model';
const TREE = `${API}/tree/main`;
const SIZE = `${API}/treesize/main`;

/** Cursors the Hub gave out, as a `Link` header holds them once decoded. */
const HUB_TOKEN =
  'ZXlKbWFXeGxYMjVoYldVaU9pSlNSVUZFVFVVdWJXUWlMQ0owY21WbFgyOXBaQ0k2SWpabU1UTTVOemxtTW1Nd01URmpNMkkxWVRCak4yTXpaRE0wTm1RelkyTXhabUV6TW1NM016TWlmUT09OjI=';
const LATER_HUB_TOKEN =
  'ZXlKbWFXeGxYMjVoYldVaU9pSmhjSEF1Y0hraUxDSjBjbVZsWDI5cFpDSTZJbVJrTW1VM09Ua3laRGhqTm1GbU5HSTBNekV4TlRsa1lXSXdOV0kxT0dZellUVXhOMkU1T1RnaWZRPT06Mw==';

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_repo_id:
    'Pass repo_id as namespace/name, exactly as hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces returns it, with the matching repo_type.',
  repo_not_found:
    'Check repo_type and the spelling, or find the repository with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces. Private repositories are never returned.',
  repo_disabled:
    'Hugging Face has disabled this repository. Choose another with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces.',
  invalid_revision:
    'Pass a branch or tag name from hfhub_list_refs, or the commit hash hfhub_get_repo returns, as revision.',
  revision_not_found:
    "List this repository's branches and tags with hfhub_list_refs, then call hfhub_list_files again with one of them as revision. A gated repository refuses that list, so for one take the commit from hfhub_get_repo.",
  invalid_path:
    'Pass a folder path as an earlier hfhub_list_files call returned it, or omit path for the root.',
  path_not_found:
    'Call hfhub_list_files with the parent folder as path, or omit path. A file is listed in its parent folder, not by its own path.',
  limit_above_cap:
    'Set limit to 100 or less, or drop include_last_commit, then call hfhub_list_files again.',
  invalid_cursor:
    'Repeat hfhub_list_files with the same arguments that returned this cursor, or omit cursor to start from the first page.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_list_files again with the same arguments.',
} as const;
type Reason = keyof typeof RECOVERY;

const CODES: Record<Reason, JsonRpcErrorCode> = {
  invalid_repo_id: JsonRpcErrorCode.ValidationError,
  repo_not_found: JsonRpcErrorCode.NotFound,
  repo_disabled: JsonRpcErrorCode.Forbidden,
  invalid_revision: JsonRpcErrorCode.ValidationError,
  revision_not_found: JsonRpcErrorCode.NotFound,
  invalid_path: JsonRpcErrorCode.ValidationError,
  path_not_found: JsonRpcErrorCode.NotFound,
  limit_above_cap: JsonRpcErrorCode.ValidationError,
  invalid_cursor: JsonRpcErrorCode.ValidationError,
  rate_limited: JsonRpcErrorCode.RateLimited,
};

const refused = (reason: Reason) => ({
  code: CODES[reason],
  reason,
  recovery: RECOVERY[reason],
});

const SIZE_UNREAD =
  "The folder's total size could not be read. Call hfhub_list_files again to retry.";
const EMPTY_PAGE = 'This page is empty: the previous page was the last.';
const lowered = (requested: number, cap: number) =>
  `limit ${requested} is above the ${cap}-row maximum, so ${cap} was applied.`;

type Listing = Data<typeof listFiles>;

const OPENING_LABELS = {
  repo_type: 'Type',
  repo_id: 'Repository',
  requested_id: 'Requested as',
  revision: 'Revision',
  path: 'Folder',
  folder_bytes: 'Total size',
  download_base_url: 'Download base URL',
};

const ROW_LABELS = {
  type: 'Type',
  path: 'Path',
  size_bytes: 'Size',
  sha256: 'SHA-256',
  git_oid: 'Git object ID',
  commit: 'Last commit',
  title: 'Title',
  date: 'Date',
};

const recorded = (name: keyof typeof errors): Response =>
  new Response(errors[name].body, {
    status: errors[name].status,
    headers: errors[name].headers as Record<string, string>,
  });

const redirectTo = (location: string) => new Response(null, { status: 307, headers: { location } });

const folderSize = (size: number) => json({ path: '/', size });

/** Lists a folder, of {@link REPO} unless the arguments name another, and checks that `content[]` shows every value of `structuredContent`. */
async function list(args: Record<string, unknown> = {}, tool = listFiles): Promise<Listing> {
  const { content, data } = await callList(tool, { ...REPO, ...args });
  const { entries, next_cursor: _cursor, notice: _notice, ...opening } = data;
  expect(content.opening).toEqual(shownAs(opening, OPENING_LABELS));
  expect(content.rows).toEqual(
    entries.map(({ last_commit, ...entry }) => ({
      title: '',
      prose: [],
      fields: shownAs({ ...entry, ...last_commit }, ROW_LABELS),
    })),
  );
  return data;
}

/** Answers both requests of a first page of the root. */
function answerRoot(page: Answer = json(tree), size: Answer = folderSize(1_000)) {
  hub.answer(TREE, page);
  hub.answer(SIZE, size);
}

/** Answers both requests of a first page with one failure. */
function answerBoth(failure: () => Response, { path = '', revision = 'main' } = {}) {
  hub.answer(`${API}/tree/${revision}${path}`, failure());
  hub.answer(`${API}/treesize/${revision}${path}`, failure());
}

const treeRequests = () => hub.requests().filter(({ pathname }) => pathname.includes('/tree/'));
const paths = (rows: readonly { path: string }[]) => rows.map(({ path }) => path);

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(listFiles).toMatchObject({
      name: 'hfhub_list_files',
      title: 'List repository files',
      description:
        "List the files and folders of a public model, dataset, or Space on the Hugging Face Hub at a branch, tag, or commit, with sizes, git object IDs, and the SHA-256 of large files. Lists one folder by default; set recursive to true for the whole tree. The first page also gives the folder's total size. Set include_last_commit to true to see when each entry last changed. To find what differs between two revisions, list the same folder at each and compare git_oid, folders first. Works on gated repositories. Read a listed text file with hfhub_read_file. Pass a commit hash as revision to keep a long listing fixed while the repository changes.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      listFiles.errors?.map(({ code, reason, recovery }) => ({ code, reason, recovery })),
    ).toEqual(
      expect.arrayContaining((Object.keys(RECOVERY) as Reason[]).map((reason) => refused(reason))),
    );
    expect(listFiles.errors).toHaveLength(Object.keys(RECOVERY).length);
  });

  it('advertises its inputs, with no maximum on the limit', () => {
    const { properties, ...root } = advertisedInput(listFiles);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      additionalProperties: false,
      required: ['repo_type', 'repo_id'],
    });
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      repo_type: described({ type: 'string', enum: ['model', 'dataset', 'space'] }),
      repo_id: described({ type: 'string' }),
      revision: described({ type: 'string', default: 'main' }),
      path: described({ type: 'string' }),
      recursive: described({ type: 'boolean', default: false }),
      include_last_commit: described({ type: 'boolean', default: false }),
      limit: described({ type: 'integer', minimum: 1, default: 25 }),
      cursor: described({ type: 'string', maxLength: 6_000 }),
    });
  });
});

describe('request', () => {
  it('asks for 25 entries of the root and for its total size', async () => {
    answerRoot();
    await list();
    expect(
      hub
        .requests()
        .map(({ href }) => href)
        .sort(),
    ).toEqual([
      `https://huggingface.co${TREE}?limit=25`,
      `https://huggingface.co${API}/treesize/main`,
    ]);
  });

  it.each<[Record<string, unknown>, string]>([
    [{ recursive: true }, 'limit=25&recursive=true'],
    [{ include_last_commit: true }, 'expand=true&limit=25'],
    [
      { recursive: true, include_last_commit: true, limit: 7 },
      'expand=true&limit=7&recursive=true',
    ],
    [{ recursive: 'true', include_last_commit: 'false', limit: '7' }, 'limit=7&recursive=true'],
    [{ recursive: ' True', include_last_commit: 'FALSE', limit: ' 7 ' }, 'limit=7&recursive=true'],
    [{ recursive: '', include_last_commit: ' ', limit: '' }, 'limit=25'],
  ])('sends %j as the Hub names it', async (args, query) => {
    answerRoot();
    await list(args);
    const params = treeRequests()[0]?.searchParams;
    params?.sort();
    expect(params?.toString()).toBe(query);
  });

  it.each<[string, Record<string, string>, string]>([
    [
      'a folder of a model',
      { repo_type: 'model', repo_id: 'a/b', path: 'onnx' },
      'models/a/b/*/main/onnx',
    ],
    ['a dataset', { repo_type: 'dataset', repo_id: 'a/b' }, 'datasets/a/b/*/main'],
    ['a Space', { repo_type: 'Spaces', repo_id: 'a/b' }, 'spaces/a/b/*/main'],
    ['an ID without a namespace', { repo_type: 'model', repo_id: 'gpt2' }, 'models/gpt2/*/main'],
    [
      'an address on hf.co',
      { repo_type: 'dataset', repo_id: 'https://hf.co/datasets/a/b' },
      'datasets/a/b/*/main',
    ],
    [
      'an address without its scheme',
      { repo_type: 'model', repo_id: 'huggingface.co/a/b' },
      'models/a/b/*/main',
    ],
    [
      'a ref with slashes, as one segment',
      { repo_type: 'dataset', repo_id: 'a/b', revision: 'refs/convert/parquet', path: 'x/train' },
      'datasets/a/b/*/refs%2Fconvert%2Fparquet/x/train',
    ],
  ])('lists %s', async (_case, args, address) => {
    hub.answer(`/api/${address.replaceAll('*', 'tree')}`, json(tree));
    hub.answer(`/api/${address.replaceAll('*', 'treesize')}`, folderSize(1));
    expect((await list(args)).entries).toHaveLength(tree.length);
  });

  it.each(['', ' ', '/', ' / '])('reads the path %j as the root', async (path) => {
    answerRoot();
    expect(await list({ path })).not.toHaveProperty('path');
  });

  it.each([
    ['one slash at each end', '/onnx/fp16/', 'onnx/fp16', 'onnx/fp16'],
    ['a space', 'my models/a b', 'my models/a b', 'my%20models/a%20b'],
    ['a query, a fragment, and a percent sign', 'a?b#c/5%', 'a?b#c/5%', 'a%3Fb%23c/5%25'],
    ['dots that are already encoded', 'a/%2e%2e/b', 'a/%2e%2e/b', 'a/%252e%252e/b'],
    [
      'Markdown',
      HOSTILE_LINE.replaceAll('//', '/'),
      HOSTILE_LINE.replaceAll('//', '/'),
      HOSTILE_LINE.replaceAll('//', '/').split('/').map(encodeURIComponent).join('/'),
    ],
  ])('takes a path with %s', async (_case, path, read, encoded) => {
    hub.answer(`${TREE}/${encoded}`, json([]));
    hub.answer(`${SIZE}/${encoded}`, folderSize(1));
    expect((await list({ path })).path).toBe(read);
  });

  it.each([
    [{ limit: 0 }, 'limit'],
    [{ limit: -1 }, 'limit'],
    [{ limit: 2.5 }, 'limit'],
    [{ recursive: 'deep' }, 'recursive'],
    [{ repo_type: 'collection' }, 'repo_type'],
    [{ cursor: 'x'.repeat(6_001) }, 'cursor'],
    [{ depth: 2 }, 'depth'],
  ])('refuses arguments outside the schema without a request: %j', async (args, named) => {
    const failure = await failTool(listFiles, { ...REPO, ...args });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.message).toContain(named);
    expect(hub.requests()).toEqual([]);
  });
});

describe('entries', () => {
  it('give the object ID of each, the real size of a file, and the hash of one in LFS', async () => {
    answerRoot(json(tree), folderSize(6_938_174_193));
    expect(await list()).toStrictEqual({
      ...REPO,
      revision: 'main',
      folder_bytes: 6_938_174_193,
      download_base_url: 'https://huggingface.co/example-org/example-model/resolve/main/',
      entries: [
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
      ],
    });
  });

  it('give the commit that last changed each one when it was asked for', async () => {
    answerRoot(json(commitTree));
    const { entries } = await list({ include_last_commit: true });
    expect(entries).toStrictEqual([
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

  it('keep their whole path and the order of the Hub, many folders deep', async () => {
    const path = 'tasks/example-task/environment/tools/servers/calendar/packages';
    hub.answer(`${TREE}/${path}`, json(deepTree));
    hub.answer(`${SIZE}/${path}`, folderSize(65_290));
    const { entries, folder_bytes } = await list({ path, recursive: true });
    const base = `${path}/example-shared/packages/testkit`;
    const folder = (name: string, git_oid: string) => ({
      path: `${base}/${name}`,
      type: 'directory',
      git_oid,
    });
    const file = (name: string, size_bytes: number, git_oid: string) => ({
      path: `${base}/${name}`,
      type: 'file',
      size_bytes,
      git_oid,
    });
    expect(entries).toStrictEqual([
      folder('examples', '0402549d81f2f6833217bab9e730895016440854'),
      folder('testkit', '4d618bb6707b76cb4c70b601c6258350b3ea48e7'),
      folder('testkit/core', 'a7e095341624595204d86e345076995a89f7d7fe'),
      file('examples/quickstart_test.py', 5_810, '63d5cdc88c67e230d5a4031006883f5e33440119'),
      file('testkit/__init__.py', 1_287, '3b3fb8b92f2e5488175682a6468f5ee6f1cf7563'),
      file('testkit/core/__init__.py', 264, '5190eaf2c4c0a7aff6e6b09ea42ff3de9d1e9e88'),
      file('testkit/core/models.py', 2_596, '98c9893485074f9f3e5c8341285b4db3ccce8f14'),
      file('pyproject.toml', 1_945, '46375e552aa4e64e377e350269fa225b6233e5f5'),
      file('uv.lock', 53_388, '6038a05b35912cba45248a0b8b136d391394292f'),
    ]);
    expect(folder_bytes).toBe(65_290);
  });

  it('leave out the hash that the Hub masks in a gated repository, and keep the rest', async () => {
    hub.answer(`${TREE}/original`, json(gatedTree));
    hub.answer(`${SIZE}/original`, folderSize(16_062_805_869));
    const { entries } = await list({ path: 'original' });
    expect(entries).toStrictEqual([
      {
        path: 'original/consolidated.00.pth',
        type: 'file',
        size_bytes: 16_060_621_688,
        git_oid: '38431bc1d77985fa7f3a14653046c9a2916a8d90',
      },
      {
        path: 'original/params.json',
        type: 'file',
        size_bytes: 199,
        git_oid: '0df11e3fad3f9420c84418a4b57cc2e87564d91b',
      },
      {
        path: 'original/tokenizer.model',
        type: 'file',
        size_bytes: 2_183_982,
        git_oid: 'a097ce5a06fce0fa3d685a8cfb175cef243dfde9',
      },
    ]);
  });

  it('tell an empty file from a size the Hub leaves out, and need no object ID', async () => {
    answerRoot(
      json([
        { type: 'file', path: '__init__.py', size: 0 },
        { type: 'file', path: 'unknown' },
      ]),
    );
    expect((await list()).entries).toStrictEqual([
      { path: '__init__.py', type: 'file', size_bytes: 0 },
      { path: 'unknown', type: 'file' },
    ]);
  });

  it('are none for an empty repository', async () => {
    answerRoot(json([]), folderSize(0));
    const data = await list();
    expect(data).toMatchObject({ entries: [], folder_bytes: 0 });
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('carry names and titles that look like Markdown unchanged', async () => {
    const lastCommit = { id: HOSTILE_TEXT, title: HOSTILE_TEXT, date: '2026-01-01T00:00:00.000Z' };
    const names = [HOSTILE_LINE, HOSTILE_TEXT, ' - a', '# b', '1. c', 'd\\', '**Path:** e | f'];
    answerRoot(
      json([
        ...names.map((path) => ({ type: 'file', path, size: 1, lastCommit })),
        { type: HOSTILE_LINE, path: 'g', size: 1 },
        { type: 'directory', path: '日本語/é 😀', size: 0 },
      ]),
    );
    const { entries } = await list({ include_last_commit: true });
    expect(paths(entries)).toEqual([...names, 'g', '日本語/é 😀']);
    expect(entries[0]?.last_commit).toEqual({
      commit: HOSTILE_TEXT,
      title: HOSTILE_TEXT,
      date: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('result', () => {
  it('opens with what was listed, then gives a line for each entry and the next page', async () => {
    hub.answer(`${TREE}/unet`, json([commitTree[0], commitTree[2]], { nextCursor: HUB_TOKEN }));
    hub.answer(`${SIZE}/unet`, folderSize(7));
    const { blocks, data } = await callTool(listFiles, {
      ...REPO,
      path: 'unet',
      include_last_commit: true,
    });
    expect(blocks).toEqual([
      [
        '**Type:** model | **Repository:** example-org/example-model | **Revision:** `main` | **Folder:** unet | **Total size:** 7 bytes | **Download base URL:** [files](<https://huggingface.co/example-org/example-model/resolve/main/>)',
        '',
        '- **Type:** directory | **Path:** original | **Git object ID:** `5ee7f18fc68fbf6098efcaea6871c72a8c223708` | **Last commit:** `a188f8abd1fd5ee2e60fc5a812a8655217c84133` | **Title:** Upload original/tokenizer.model with huggingface_hub | **Date:** 2024-07-22T08:08:00.000Z',
        '- **Type:** file | **Path:** model.safetensors | **Size:** 1617824864 bytes | **SHA-256:** `542566a422ae4f3fd23f1ba11add198fca01bbf82e66e6a2857b3f608b1eb9d1` | **Git object ID:** `d31c58c2bcd43b726463567df91f9a2b0581dd8e` | **Last commit:** `57d207fdeb9f44fffde0a0fd30f2cd792df93de5` | **Title:** Upload WhisperForConditionalGeneration | **Date:** 2024-10-01T08:00:34.000Z',
        '',
        `Next page: same arguments, with cursor \`${data.next_cursor}\``,
      ].join('\n'),
    ]);
  });

  it.each([
    [
      'dataset',
      'refs/convert/parquet',
      'https://huggingface.co/datasets/a/b/resolve/refs%2Fconvert%2Fparquet/',
    ],
    ['space', 'v1.0', 'https://huggingface.co/spaces/a/b/resolve/v1.0/'],
  ])('gives the address a %s downloads from at %s', async (repo_type, revision, url) => {
    const base = `/api/${repo_type}s/a/b`;
    hub.answer(`${base}/tree/${encodeURIComponent(revision)}`, json(tree));
    hub.answer(`${base}/treesize/${encodeURIComponent(revision)}`, folderSize(1));
    const data = await list({ repo_type, repo_id: 'a/b', revision });
    expect(data.download_base_url).toBe(url);
    expect(data.revision).toBe(revision);
  });

  it('gives the current ID of a renamed repository, also in the download address', async () => {
    const current = '/api/models/openai-community/gpt2';
    hub.answer('/api/models/gpt2/tree/main', (url) =>
      redirectTo(`${current}/tree/main${url.search}`),
    );
    hub.answer('/api/models/gpt2/treesize/main', redirectTo(`${current}/treesize/main`));
    hub.answer(`${current}/tree/main`, json(tree));
    hub.answer(`${current}/treesize/main`, folderSize(5));
    expect(await list({ repo_id: 'gpt2' })).toMatchObject({
      repo_id: 'openai-community/gpt2',
      requested_id: 'gpt2',
      folder_bytes: 5,
      download_base_url: 'https://huggingface.co/openai-community/gpt2/resolve/main/',
    });
  });
});

describe('total size', () => {
  it.each<[string, () => Answer]>([
    ['is refused', () => new Response('', { status: 403 })],
    ['is not found', () => recorded('entryNotFoundTree')],
    ['has another shape', () => json({ path: '/' })],
    ['meets a spent quota', () => quotaSpent(118)],
  ])('is left out with a notice when it %s, and the list is still given', async (_case, size) => {
    answerRoot(json(tree), size());
    const data = await list();
    expect(data.entries).toHaveLength(tree.length);
    expect(data).not.toHaveProperty('folder_bytes');
    expect(data.notice).toBe(SIZE_UNREAD);
  });

  it('is read again by the next call, which keeps the list', async () => {
    answerRoot(json(tree), new Response('', { status: 403 }));
    await list();
    hub.answer(SIZE, folderSize(9));
    const data = await list();
    expect(data.folder_bytes).toBe(9);
    expect(data).not.toHaveProperty('notice');
    expect(treeRequests()).toHaveLength(1);
  });

  it('does not turn a cancelled call into a notice', async () => {
    const controller = new AbortController();
    answerRoot(json(tree), () => {
      controller.abort();
      return new Response('', { status: 403 });
    });
    const { code } = await failTool(listFiles, REPO, { signal: controller.signal });
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

describe('pages', () => {
  it('cover a folder across three answers of the Hub, with its size on the first alone', async () => {
    hub.answer(
      TREE,
      json(deepTree.slice(0, 4), { nextCursor: HUB_TOKEN }),
      json(deepTree.slice(4, 8), { nextCursor: LATER_HUB_TOKEN }),
      json(deepTree.slice(8)),
    );
    hub.answer(SIZE, folderSize(65_290));
    const args = { recursive: true, limit: 4 };

    const first = await list(args);
    expect(first.folder_bytes).toBe(65_290);
    const second = await list({ ...args, cursor: first.next_cursor });
    const third = await list({ ...args, cursor: second.next_cursor });

    expect([first, second, third].flatMap(({ entries }) => paths(entries))).toEqual(
      paths(deepTree),
    );
    for (const later of [second, third]) {
      expect(later).not.toHaveProperty('folder_bytes');
      expect(later).not.toHaveProperty('notice');
    }
    expect(third).not.toHaveProperty('next_cursor');
    expect(hub.requests()).toHaveLength(4);
    expect(treeRequests().map(({ searchParams }) => Object.fromEntries(searchParams))).toEqual([
      { recursive: 'true', limit: '4' },
      { recursive: 'true', limit: '4', cursor: HUB_TOKEN },
      { recursive: 'true', limit: '4', cursor: LATER_HUB_TOKEN },
    ]);
  });

  it('say that an empty later page follows the last one', async () => {
    hub.answer(TREE, json(tree, { nextCursor: HUB_TOKEN }), json([]));
    hub.answer(SIZE, folderSize(1));
    const { next_cursor: cursor } = await list();
    expect(await list({ cursor })).toMatchObject({ entries: [], notice: EMPTY_PAGE });
  });

  it('say nothing about a later page without entries that still has a next one', async () => {
    hub.answer(
      TREE,
      json(tree, { nextCursor: HUB_TOKEN }),
      json([], { nextCursor: LATER_HUB_TOKEN }),
    );
    hub.answer(SIZE, folderSize(1));
    const { next_cursor: cursor } = await list();
    const data = await list({ cursor });
    expect(data.next_cursor).toBeDefined();
    expect(data).not.toHaveProperty('notice');
  });
});

describe('cursor', () => {
  const ARGS = { path: 'unet', revision: 'v1' };

  async function firstPage() {
    hub.answer(`${API}/tree/v1/unet`, json(tree, { nextCursor: HUB_TOKEN }));
    hub.answer(`${API}/treesize/v1/unet`, folderSize(1));
    return (await list(ARGS)).next_cursor;
  }

  it('holds no address of the Hub', async () => {
    const cursor = await firstPage();
    expect(Buffer.from(cursor ?? '', 'base64url').toString()).not.toMatch(/https?:|\/api\//);
  });

  it('may change its limit', async () => {
    const cursor = await firstPage();
    hub.answer(`${API}/tree/v1/unet`, json([]));
    await list({ ...ARGS, limit: 500, cursor });
    expect(treeRequests()[1]?.searchParams.get('limit')).toBe('500');
    expect(treeRequests()[1]?.searchParams.get('cursor')).toBe(HUB_TOKEN);
  });

  it('is good for another spelling of the same call', async () => {
    const cursor = await firstPage();
    hub.answer(`${API}/tree/v1/unet`, json([]));
    await list({
      repo_type: 'Models',
      repo_id: 'https://huggingface.co/example-org/example-model',
      revision: ' v1 ',
      path: '/unet/',
      recursive: 'false',
      cursor,
    });
    expect(treeRequests()).toHaveLength(2);
  });

  it.each([
    [{ repo_type: 'dataset' }],
    [{ repo_id: 'example-org/another-model' }],
    [{ revision: 'v2' }],
    [{ path: 'vae' }],
    [{ path: '' }],
    [{ recursive: true }],
    [{ include_last_commit: true }],
  ])('is refused, without a request, once %j changes', async (change) => {
    const cursor = await firstPage();
    const failure = await failTool(listFiles, { ...REPO, ...ARGS, ...change, cursor });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toHaveLength(2);
  });

  it.each(['garbage', HUB_TOKEN, 'bnVsbA', 'e30'])(
    'is refused, without a request, when this tool did not give it: %s',
    async (cursor) => {
      const failure = await failTool(listFiles, { ...REPO, cursor });
      expectFailure(failure, refused('invalid_cursor'));
      expect(hub.requests()).toEqual([]);
    },
  );

  it('is ignored when blank', async () => {
    answerRoot();
    expect((await list({ cursor: ' ' })).folder_bytes).toBe(1_000);
  });

  it.each(['invalidTreeCursor', 'treeCursorOfAnotherRepo'] as const)(
    'is refused when the Hub refuses it: %s',
    async (answer) => {
      const cursor = await firstPage();
      hub.answer(`${API}/tree/v1/unet`, recorded(answer));
      const failure = await failTool(listFiles, { ...REPO, ...ARGS, cursor });
      expectFailure(failure, refused('invalid_cursor'));
    },
  );

  it('does not hide that the revision is gone', async () => {
    const cursor = await firstPage();
    hub.answer(`${API}/tree/v1/unet`, recorded('revisionNotFoundTree'));
    const failure = await failTool(listFiles, { ...REPO, ...ARGS, cursor });
    expectFailure(failure, refused('revision_not_found'));
  });
});

describe('limit', () => {
  const sent = () => treeRequests()[0]?.searchParams.get('limit');

  it.each<[Record<string, unknown>, string, string | undefined]>([
    [{ limit: 1 }, '1', undefined],
    [{ limit: 1_000 }, '1000', undefined],
    [{ limit: 1_001 }, '1000', lowered(1_001, 1_000)],
    [{ limit: Number.MAX_SAFE_INTEGER }, '1000', lowered(Number.MAX_SAFE_INTEGER, 1_000)],
    [{ limit: 100, include_last_commit: true }, '100', undefined],
    [{ limit: 101, include_last_commit: true }, '100', lowered(101, 100)],
    [{ limit: 5_000, include_last_commit: true }, '100', lowered(5_000, 100)],
    [{ limit: 101, recursive: true }, '101', undefined],
  ])('of %j is sent as %s', async (args, applied, notice) => {
    answerRoot();
    const data = await list(args);
    expect(sent()).toBe(applied);
    expect(data.notice).toBe(notice);
  });

  it('that was lowered shares the page of the limit it was lowered to', async () => {
    answerRoot();
    await list({ limit: 1_000 });
    expect((await list({ limit: 2_000 })).notice).toBe(lowered(2_000, 1_000));
    expect(hub.requests()).toHaveLength(2);
  });

  it('comes first in a notice that has more to say', async () => {
    answerRoot(json(tree), new Response('', { status: 403 }));
    expect((await list({ limit: 1_001 })).notice).toBe(`${lowered(1_001, 1_000)} ${SIZE_UNREAD}`);
  });

  it('is lowered on a later page too', async () => {
    hub.answer(TREE, json(tree, { nextCursor: HUB_TOKEN }), json([]));
    hub.answer(SIZE, folderSize(1));
    const { next_cursor: cursor } = await list({ include_last_commit: true });
    const data = await list({ include_last_commit: true, limit: 101, cursor });
    expect(treeRequests()[1]?.searchParams.get('limit')).toBe('100');
    expect(data.notice).toBe(`${lowered(101, 100)} ${EMPTY_PAGE}`);
  });
});

describe('limit in strict mode', () => {
  it('advertises the cap', () => {
    expect(advertisedInput(strict.listFiles).properties.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 1_000,
      default: 25,
    });
  });

  it('is refused above 1,000 by the schema', async () => {
    const failure = await failTool(strict.listFiles, { ...REPO, limit: 1_001 });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.message).toContain('limit');
    expect(hub.requests()).toEqual([]);
  });

  it.each([101, 1_000])('is refused at %i with last commits, without a request', async (limit) => {
    const failure = await failTool(strict.listFiles, {
      ...REPO,
      limit,
      include_last_commit: true,
    });
    expectFailure(failure, refused('limit_above_cap'));
    expect(failure.message).toContain(String(limit));
    expect(failure.message).toContain('100');
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    [{ limit: 1_000 }, '1000'],
    [{ limit: 100, include_last_commit: true }, '100'],
    [{ include_last_commit: true }, '25'],
  ])('is served as asked for %j', async (args, limit) => {
    answerRoot();
    const data = await list(args, strict.listFiles);
    expect(treeRequests()[0]?.searchParams.get('limit')).toBe(limit);
    expect(data).not.toHaveProperty('notice');
  });
});

describe('failures', () => {
  it.each([
    'not a repo',
    '',
    'a/b/c',
    'a--b',
    '../b',
    'datasets/a/b',
    'https://huggingface.co/a/b/tree/main',
    'https://example.com/a/b',
  ])('give invalid_repo_id for %j, without a request', async (repo_id) => {
    const failure = await failTool(listFiles, { repo_type: 'model', repo_id });
    expectFailure(failure, refused('invalid_repo_id'));
    expect(hub.requests()).toEqual([]);
  });

  it.each(['a b', '../main', 'main/', 'a//b', 'main.lock', '.main', 'HEAD~1', 'a\u0000b'])(
    'give invalid_revision for %j, without a request',
    async (revision) => {
      const failure = await failTool(listFiles, { ...REPO, revision });
      expectFailure(failure, refused('invalid_revision'));
      expect(hub.requests()).toEqual([]);
    },
  );

  it.each([
    '//',
    '//onnx',
    'a//b',
    '.',
    './onnx',
    '..',
    'a/../../b',
    'onnx/..',
    'a\nb',
    'a\u0000',
    'a\ud800',
    'x'.repeat(1_025),
  ])('give invalid_path for %j, without a request', async (path) => {
    const failure = await failTool(listFiles, { ...REPO, path });
    expectFailure(failure, refused('invalid_path'));
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    ['spaces', ' '],
    ['line breaks', '\n'],
  ])('give invalid_path for a name after a very long run of %s', async (_case, space) => {
    const failure = await failTool(listFiles, { ...REPO, path: `${space.repeat(100_000)}onnx` });
    expectFailure(failure, refused('invalid_path'));
    expect(failure.message).toContain('at most 1024 characters');
    expect(hub.requests()).toEqual([]);
  });

  it('give repo_not_found for a missing or private repository, without speaking of a login', async () => {
    answerBoth(() => recorded('repoNotFound'));
    const failure = await failTool(listFiles, REPO);
    expectFailure(failure, refused('repo_not_found'));
    expect(failure.message).toContain('example-org/example-model');
    expect(failure.text).not.toMatch(/username|password|token|log in/i);
  });

  it('give repo_disabled', async () => {
    const headers = { 'x-error-message': 'Access to this resource is disabled.' };
    answerBoth(() => new Response('', { status: 403, headers }));
    expectFailure(await failTool(listFiles, REPO), refused('repo_disabled'));
  });

  it('give revision_not_found, naming the revision', async () => {
    answerBoth(() => recorded('revisionNotFoundTree'), { revision: 'nope' });
    const failure = await failTool(listFiles, { ...REPO, revision: 'nope' });
    expectFailure(failure, refused('revision_not_found'));
    expect(failure.message).toContain('nope');
  });

  it.each(['config.json', 'missing/folder', 'a_*b*_ [c](d)'])(
    'give path_not_found for a file or a missing folder, naming it: %s',
    async (path) => {
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      answerBoth(() => recorded('entryNotFoundTree'), { path: `/${encoded}` });
      const failure = await failTool(listFiles, { ...REPO, path });
      expectFailure(failure, refused('path_not_found'));
      expect(failure.message).toContain(path);
      expect(readMarkdown(failure.text)[0]?.text).toBe(`Error: ${failure.message}`);
    },
  );

  it('give rate_limited with the wait the Hub names', async () => {
    answerBoth(() => quotaSpent(118));
    const failure = await failTool(listFiles, REPO);
    expectFailure(failure, refused('rate_limited'));
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });

  it('say that the Hub answered in an unknown form, and do not list half of it', async () => {
    answerRoot(json([{ type: 'file', path: 'a', size: 1 }, { size: 2 }]));
    const failure = await failTool(listFiles, REPO);
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.retryable).toBe(false);
  });
});
