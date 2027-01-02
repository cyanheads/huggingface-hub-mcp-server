/**
 * @fileoverview Tests for hfhub_read_file, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/read-file.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import { readCard } from '../fixtures/huggingface-hub/read-card.js';
import {
  advertisedInput,
  callTool,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  quotaSpent,
  readMarkdown,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const hub = useHub();
const { readFile } = await hub.load(
  () => import('@/mcp-server/tools/definitions/read-file.tool.js'),
);

const COMMIT = '607a30d783dfa663caf39e06633721c8d4cfcd7e';
const MIB = 1024 * 1024;

const CONFIG = '{\n  "model_type": "gpt2",\n  "n_layer": 12\n}\n';
const REPO = { repo_type: 'model', repo_id: 'example-org/example-model' };
const RAW = '/example-org/example-model/raw/main';

/** {@link HOSTILE_LINE} as a file name, which cannot hold a slash. */
const HOSTILE_NAME = HOSTILE_LINE.replaceAll('/', '');

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_repo_id:
    'Pass repo_id as namespace/name, exactly as hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces returns it, with the matching repo_type.',
  repo_not_found:
    'Check repo_type and the spelling, or find the repository with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces. Private repositories are never returned.',
  repo_disabled:
    'Hugging Face has disabled this repository. Choose another with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces.',
  repo_gated:
    "This server cannot read the file; a person with approval can, on the repository's huggingface.co page. hfhub_read_card still returns the README, whose metadata section can hold the license terms, and hfhub_list_files still lists the files.",
  invalid_revision:
    'Pass a branch or tag name from hfhub_list_refs, or the commit hash hfhub_get_repo returns, as revision.',
  revision_not_found:
    "List this repository's branches and tags with hfhub_list_refs, then call hfhub_read_file again with one of them as revision. A gated repository refuses that list, so for one take the commit from hfhub_get_repo.",
  invalid_path:
    'Pass a file path exactly as hfhub_list_files returns it, relative to the repository root.',
  path_not_found: 'List the parent folder with hfhub_list_files, then pass one of its file paths.',
  not_text:
    'Choose a text file from hfhub_list_files. For this one, that tool gives the size, download_base_url, and, when the file is stored in LFS, the SHA-256.',
  file_too_large:
    'Choose a file of at most 16 MiB from hfhub_list_files. For this one, that tool gives the size, download_base_url, and, when the file is stored in LFS, the SHA-256.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_read_file again with the same arguments.',
} as const;
type Reason = keyof typeof RECOVERY;

const CODES: Record<Reason, JsonRpcErrorCode> = {
  invalid_repo_id: JsonRpcErrorCode.ValidationError,
  repo_not_found: JsonRpcErrorCode.NotFound,
  repo_disabled: JsonRpcErrorCode.Forbidden,
  repo_gated: JsonRpcErrorCode.Forbidden,
  invalid_revision: JsonRpcErrorCode.ValidationError,
  revision_not_found: JsonRpcErrorCode.NotFound,
  invalid_path: JsonRpcErrorCode.ValidationError,
  path_not_found: JsonRpcErrorCode.NotFound,
  not_text: JsonRpcErrorCode.ValidationError,
  file_too_large: JsonRpcErrorCode.ValidationError,
  rate_limited: JsonRpcErrorCode.RateLimited,
};

const refused = (reason: Reason) => ({
  code: CODES[reason],
  reason,
  recovery: RECOVERY[reason],
});

/** The label of each output field but the text, which has a block of its own. */
const LABELS = {
  repo_type: 'Type',
  repo_id: 'Repository',
  requested_id: 'Requested as',
  revision: 'Revision',
  commit: 'Commit',
  path: 'Path',
  offset: 'Starts at',
  total_chars: 'Total characters',
  next_offset: 'Next offset',
};

type Body = ConstructorParameters<typeof Response>[0];

/** A file as `/raw/` sends it. */
const file = (body: Body, contentType = 'text/plain; charset=utf-8') =>
  new Response(body, { headers: { 'content-type': contentType, 'x-repo-commit': COMMIT } });

const recorded = (name: keyof typeof errors): Response =>
  new Response(errors[name].body, {
    status: errors[name].status,
    headers: errors[name].headers as Record<string, string>,
  });

const redirectTo = (location: string) => new Response(null, { status: 307, headers: { location } });

/** Reads a file, of {@link REPO} unless the arguments name another, and checks that `content[]` shows every value of `structuredContent` and the same text. */
async function read(args: Record<string, unknown>) {
  const { blocks, data } = await callTool(readFile, { ...REPO, ...args });
  const [result = '', trailer = ''] = blocks;
  const [opening, ...body] = readMarkdown(result);
  const { notice, text, ...fields } = data;
  expect(opening?.fields).toEqual({
    ...shownAs(fields, LABELS),
    'Ends at': String(data.offset + text.length),
  });
  expect(body.map((line) => [line.kind, line.text])).toEqual(
    text === ''
      ? []
      : [
          ['text', "File text written by the repository's authors, shown as data:"],
          ['fence', text],
        ],
  );
  expect(trailer.trim()).toBe(notice === undefined ? '' : `> ${notice}`);
  return data;
}

/** Reads a file whose content is `body`. */
async function readBody(body: Body, args: Record<string, unknown> = {}) {
  hub.answer(`${RAW}/file.txt`, file(body));
  return await read({ path: 'file.txt', ...args });
}

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(readFile).toMatchObject({
      name: 'hfhub_read_file',
      title: 'Read repository file',
      description:
        "Read one text file of a public model, dataset, or Space on the Hugging Face Hub at a branch, tag, or commit: a license, config.json, requirements.txt, source code, CSV, JSONL, or tokenizer.json. Text files stored in LFS are readable up to 16 MiB; files over 16 MiB and binary files are refused. A file longer than max_chars comes back in parts, and next_offset says where the next one starts. hfhub_read_card splits a README by heading; this tool returns any text file, README.md included, by character position. In a gated repository only README.md can be read. The text is written by the repository's authors.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      readFile.errors?.map(({ code, reason, recovery }) => ({ code, reason, recovery })),
    ).toEqual(
      expect.arrayContaining((Object.keys(RECOVERY) as Reason[]).map((reason) => refused(reason))),
    );
    expect(readFile.errors).toHaveLength(Object.keys(RECOVERY).length);
  });

  it('advertises its inputs, with no maximum on a number', () => {
    const { properties, ...root } = advertisedInput(readFile);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      additionalProperties: false,
      required: ['repo_type', 'repo_id', 'path'],
    });
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      repo_type: described({ type: 'string', enum: ['model', 'dataset', 'space'] }),
      repo_id: described({ type: 'string' }),
      path: described({ type: 'string' }),
      revision: described({ type: 'string', default: 'main' }),
      offset: described({ type: 'integer', minimum: 0, default: 0 }),
      max_chars: described({ type: 'integer', minimum: 1, default: 24_000 }),
    });
  });
});

describe('request', () => {
  it.each<[string, Record<string, string>, string]>([
    ['a model', { repo_type: 'model', repo_id: 'a/b' }, '/a/b/raw/main'],
    ['a dataset', { repo_type: 'dataset', repo_id: 'a/b' }, '/datasets/a/b/raw/main'],
    ['a Space', { repo_type: 'space', repo_id: 'a/b' }, '/spaces/a/b/raw/main'],
    ['a type in the plural', { repo_type: 'Datasets', repo_id: 'a/b' }, '/datasets/a/b/raw/main'],
    [
      'an ID with its type as prefix',
      { repo_type: 'dataset', repo_id: ' datasets/a/b ' },
      '/datasets/a/b/raw/main',
    ],
    [
      'an address on huggingface.co',
      { repo_type: 'space', repo_id: 'https://huggingface.co/spaces/a/b' },
      '/spaces/a/b/raw/main',
    ],
    [
      'an address without its scheme',
      { repo_type: 'dataset', repo_id: 'huggingface.co/datasets/a/b' },
      '/datasets/a/b/raw/main',
    ],
    ['an ID without a namespace', { repo_type: 'model', repo_id: 'gpt2' }, '/gpt2/raw/main'],
    [
      'main, for a blank revision',
      { repo_type: 'model', repo_id: 'a/b', revision: ' ' },
      '/a/b/raw/main',
    ],
    ['a commit', { repo_type: 'model', repo_id: 'a/b', revision: COMMIT }, `/a/b/raw/${COMMIT}`],
    [
      'a ref with slashes, as one segment',
      { repo_type: 'dataset', repo_id: 'a/b', revision: 'refs/convert/parquet' },
      '/datasets/a/b/raw/refs%2Fconvert%2Fparquet',
    ],
  ])('reads from %s, once and without a query', async (_case, args, folder) => {
    hub.answer(`${folder}/config.json`, file(CONFIG));
    const data = await read({ ...args, path: 'config.json' });
    expect(hub.requests().map(({ href }) => href)).toEqual([
      `https://huggingface.co${folder}/config.json`,
    ]);
    expect(data.text).toBe(CONFIG);
  });

  it.each([
    ['a file several folders deep', 'a/b_c/d.e/f/g.txt', 'a/b_c/d.e/f/g.txt'],
    ['spaces, also around the name', ' my notes .txt ', '%20my%20notes%20.txt%20'],
    ['what would start a query or a fragment', 'a?b#c.txt', 'a%3Fb%23c.txt'],
    ['a percent sign', '100%.txt', '100%25.txt'],
    ['dots that are already encoded', 'a/%2e%2e/b.txt', 'a/%252e%252e/b.txt'],
    ['a slash that is already encoded', 'a%2Fb.txt', 'a%252Fb.txt'],
    ['a backslash', 'a\\..\\b.txt', 'a%5C..%5Cb.txt'],
    ['names that only start with dots', '..a/...', '..a/...'],
    ['other scripts', '日本語/é.txt', '%E6%97%A5%E6%9C%AC%E8%AA%9E/%C3%A9.txt'],
    ['Markdown', HOSTILE_NAME, encodeURIComponent(HOSTILE_NAME)],
  ])('takes a path with %s, each segment encoded', async (_case, path, encoded) => {
    hub.answer(`${RAW}/${encoded}`, file(CONFIG));
    expect((await read({ path })).path).toBe(path);
    expect(hub.requests()[0]?.href).toBe(`https://huggingface.co${RAW}/${encoded}`);
  });

  it.each(['/docs/a.txt', 'docs/a.txt/', '/docs/a.txt/'])(
    'drops one slash at each end of %s',
    async (path) => {
      hub.answer(`${RAW}/docs/a.txt`, file(CONFIG));
      expect((await read({ path })).path).toBe('docs/a.txt');
    },
  );

  it('takes a path of 1,024 characters', async () => {
    const path = 'x'.repeat(1_024);
    hub.answer(`${RAW}/${path}`, file(CONFIG));
    expect((await read({ path })).path).toBe(path);
  });

  it('takes numbers sent as text', async () => {
    expect((await readBody('0123456789', { offset: '2', max_chars: '3' })).text).toBe('234');
  });

  it.each([
    [{ path: 'a', offset: -1 }, 'offset'],
    [{ path: 'a', offset: 0.5 }, 'offset'],
    [{ path: 'a', max_chars: 0 }, 'max_chars'],
    [{ path: 'a', max_chars: 1.5 }, 'max_chars'],
    [{ path: 'a', repo_type: 'collection' }, 'repo_type'],
    [{ path: 'a', repo_type: '' }, 'repo_type'],
    [{ path: 'a', limit: 5 }, 'limit'],
    [{}, 'path'],
  ])('refuses arguments outside the schema without a request: %j', async (args, named) => {
    const failure = await failTool(readFile, { ...REPO, ...args });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.message).toContain(named);
    expect(hub.requests()).toEqual([]);
  });
});

describe('result', () => {
  it('gives a file that fits whole, and says nothing about parts', async () => {
    hub.answer(`${RAW}/onnx/config.json`, file(CONFIG));
    expect(await read({ path: 'onnx/config.json' })).toStrictEqual({
      repo_type: 'model',
      repo_id: 'example-org/example-model',
      revision: 'main',
      path: 'onnx/config.json',
      commit: COMMIT,
      total_chars: 44,
      offset: 0,
      text: CONFIG,
    });
  });

  it('opens with what was read, then gives the text in a fenced block', async () => {
    hub.answer(`${RAW}/onnx/config.json`, file(CONFIG));
    const { blocks } = await callTool(readFile, {
      ...REPO,
      path: 'onnx/config.json',
      max_chars: 26,
    });
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toBe(
      [
        `**Type:** model | **Repository:** example-org/example-model | **Revision:** \`main\` | **Commit:** \`${COMMIT}\` | **Path:** onnx/config.json | **Starts at:** 0 | **Ends at:** 26 | **Total characters:** 44 | **Next offset:** 26`,
        '',
        "File text written by the repository's authors, shown as data:",
        '```',
        '{\n  "model_type": "gpt2",\n',
        '```',
      ].join('\n'),
    );
    expect(blocks[1]?.trim()).toBe(
      `> Characters 0 to 26 of 44. For the next part, call hfhub_read_file with the same path, revision set to ${COMMIT}, and offset set to 26.`,
    );
  });

  it('gives the current ID of a renamed repository beside the one that was asked for', async () => {
    hub.answer(
      '/gpt2/raw/main/config.json',
      redirectTo('/openai-community/gpt2/raw/main/config.json'),
    );
    hub.answer('/openai-community/gpt2/raw/main/config.json', file(CONFIG));
    expect(await read({ repo_id: 'gpt2', path: 'config.json' })).toMatchObject({
      repo_id: 'openai-community/gpt2',
      requested_id: 'gpt2',
      text: CONFIG,
    });
  });

  it('gives the right case of an ID written in another', async () => {
    hub.answer(
      '/datasets/Rajpurkar/SQuAD/raw/main/a.txt',
      redirectTo('/datasets/rajpurkar/squad/raw/main/a.txt'),
    );
    hub.answer('/datasets/rajpurkar/squad/raw/main/a.txt', file('a'));
    expect(
      await read({ repo_type: 'dataset', repo_id: 'Rajpurkar/SQuAD', path: 'a.txt' }),
    ).toMatchObject({ repo_id: 'rajpurkar/squad', requested_id: 'Rajpurkar/SQuAD' });
  });

  it('shows a revision that holds Markdown', async () => {
    const revision = 'fix/`a``b`|_c_<d>&amp;#1';
    hub.answer(`/example-org/example-model/raw/${encodeURIComponent(revision)}/a.txt`, file('a'));
    expect((await read({ path: 'a.txt', revision })).revision).toBe(revision);
  });
});

describe('text', () => {
  it.each([
    ['CRLF', 'a\r\nb\r\n', 'a\nb\n'],
    ['CR', 'a\rb\r', 'a\nb\n'],
    ['every kind of line break', 'a\r\n\r\rb\n\rc', 'a\n\n\nb\n\nc'],
  ])('reads %s as LF, and counts characters after that', async (_case, body, text) => {
    const data = await readBody(body);
    expect(data.text).toBe(text);
    expect(data.total_chars).toBe(text.length);
  });

  it.each([
    ['no final line break', 'kokoro>=0.9.4'],
    ['blank lines at both ends', '\n\n a \n\n\n'],
    ['one line break alone', '\n'],
    ['spaces alone', '   '],
    ['tabs, form feeds, and escape codes', '\ta\f\v\u001b[31mb\u0007'],
    ['separators of other scripts', 'a\u2028b\u2029c\u0085d'],
    ['a byte order mark', '\ufeffa'],
    ['characters of two code units', '𝔘𝔫𝔦 😀 👩‍👩‍👧'],
    ['Markdown', HOSTILE_TEXT],
    ['fences', '```\na\n````\nb\n```js\nc'],
    ['a fence as its last line', 'a\n`````'],
    ['what looks like the end of a result', '\n\n**Next offset:** 3\n\n> notice'],
  ])('is the same on both surfaces for a file with %s', async (_case, body) => {
    const data = await readBody(body);
    expect(data.text).toBe(body);
    expect(data.total_chars).toBe(body.length);
  });

  it('is empty for an empty file, which the notice says', async () => {
    const data = await readBody('');
    expect(data).toMatchObject({ text: '', total_chars: 0, notice: 'This file is empty.' });
    expect(data).not.toHaveProperty('next_offset');
  });

  it('is given when a file only quotes an LFS pointer', async () => {
    const quoted = `See:\nversion https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 1\n`;
    expect((await readBody(quoted)).text).toBe(quoted);
  });
});

describe('parts', () => {
  const DIGITS = '0123456789';

  it('starts at the first character, and is as long as the default, for blanks', async () => {
    const data = await readBody(DIGITS, { offset: '', max_chars: ' ' });
    expect(data).toMatchObject({ text: DIGITS, offset: 0 });
  });

  it.each<[{ max_chars?: number; offset?: number }, string, number | undefined]>([
    [{ max_chars: 9 }, '012345678', 9],
    [{ max_chars: 10 }, DIGITS, undefined],
    [{ max_chars: 11 }, DIGITS, undefined],
    [{ max_chars: Number.MAX_SAFE_INTEGER }, DIGITS, undefined],
    [{ offset: 4, max_chars: 3 }, '456', 7],
    [{ offset: 7, max_chars: 3 }, '789', undefined],
    [{ offset: 7, max_chars: 2 }, '78', 9],
    [{ offset: 9 }, '9', undefined],
    [{ offset: 9, max_chars: Number.MAX_SAFE_INTEGER }, '9', undefined],
  ])('of ten characters for %j', async (args, text, next) => {
    const { offset = 0 } = args;
    const data = await readBody(DIGITS, args);
    expect(data).toMatchObject({ text, offset, total_chars: 10 });
    expect(data.next_offset).toBe(next);
    expect(data.notice).toBe(
      next === undefined
        ? undefined
        : `Characters ${offset} to ${next} of 10. For the next part, call hfhub_read_file with the same path, revision set to ${COMMIT}, and offset set to ${next}.`,
    );
  });

  it('hold 24,000 characters unless asked otherwise', async () => {
    const data = await readBody('x'.repeat(24_001));
    expect(data.text).toHaveLength(24_000);
    expect(data.next_offset).toBe(24_000);
  });

  it('are not needed for a file of exactly 24,000 characters', async () => {
    const data = await readBody('x'.repeat(24_000));
    expect(data.text).toHaveLength(24_000);
    expect(data).not.toHaveProperty('next_offset');
    expect(data).not.toHaveProperty('notice');
  });

  it.each([10, 11, 5_000_000])(
    'are empty at %i, past the end of ten characters',
    async (offset) => {
      const data = await readBody(DIGITS, { offset });
      expect(data).toMatchObject({
        text: '',
        total_chars: 10,
        notice: `offset ${offset} is past the end: this file has 10 characters.`,
      });
      expect(data).not.toHaveProperty('next_offset');
    },
  );

  it('say that an empty file is empty, whatever the offset', async () => {
    const data = await readBody('', { offset: 3 });
    expect(data.text).toBe('');
    expect(data.notice).toContain('This file is empty.');
  });

  /** Reads a file part by part, each from the offset that the one before gave. */
  async function readAll(body: string, maxChars: number) {
    hub.answer(`/example-org/example-model/raw/${COMMIT}/file.txt`, file(body));
    const parts: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const data = await read({ path: 'file.txt', revision: COMMIT, offset, max_chars: maxChars });
      expect(data.offset).toBe(offset);
      expect(data.text.isWellFormed()).toBe(true);
      if (data.next_offset !== undefined) expect(data.next_offset).toBeGreaterThan(offset);
      parts.push(data.text);
      offset = data.next_offset;
    }
    return parts;
  }

  it.each([1, 2, 3, 7, 1_000])(
    'of %i characters join into the file, from one request',
    async (maxChars) => {
      const text = 'a😀b\n```\n𝔘😀😀c\né日\n';
      expect((await readAll(text, maxChars)).join('')).toBe(text);
      expect(hub.requests()).toHaveLength(1);
    },
  );

  it('of a long README join into the file', async () => {
    const card = readCard('long');
    const parts = await readAll(card, 5_000);
    expect(parts).toHaveLength(Math.ceil(card.length / 5_000));
    expect(parts.join('')).toBe(card);
  });

  it('are cut after CRLF was read as one character', async () => {
    expect(await readAll('ab\r\ncd\r\n\r\nef', 3)).toEqual(['ab\n', 'cd\n', '\nef']);
  });

  it.each([
    ['ends', { offset: 0, max_chars: 2 }, { offset: 0, text: 'a😀', next_offset: 3 }],
    ['starts', { offset: 2, max_chars: 2 }, { offset: 1, text: '😀b', next_offset: 4 }],
    ['starts and ends', { offset: 2, max_chars: 1 }, { offset: 1, text: '😀', next_offset: 3 }],
  ])(
    'take a character of two code units whole when one %s inside it',
    async (_case, args, part) => {
      expect(await readBody('a😀bc', args)).toMatchObject(part);
    },
  );

  it('of another revision are read from that revision', async () => {
    hub.answer(`${RAW}/file.txt`, file('first'));
    hub.answer('/example-org/example-model/raw/v2/file.txt', file('second'));
    expect((await read({ path: 'file.txt', offset: 1 })).text).toBe('irst');
    expect((await read({ path: 'file.txt', offset: 1, revision: 'v2' })).text).toBe('econd');
  });

  it('of a file over 4 MiB are read again, since it is not kept', async () => {
    const large = 'x'.repeat(5 * MIB);
    hub.answer(`${RAW}/file.txt`, file(large), file(large));
    await read({ path: 'file.txt', max_chars: 10 });
    const data = await read({ path: 'file.txt', offset: 5 * MIB - 3, max_chars: 10 });
    expect(data).toMatchObject({ text: 'xxx', total_chars: 5 * MIB });
    expect(hub.requests()).toHaveLength(2);
  });
});

describe('files stored in LFS and files that are not text', () => {
  const SHA256 = 'd1e264882b17618db4f4a00b6f87f48134222bc5c15eefb3d46aae9519e89d11';
  const pointer = (size: number, sha256 = SHA256) =>
    `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${size}\n`;
  const STORAGE_BASE =
    'https://us.aws.cdn.hf.co/xet-bridge-us/67a404bc8c6d42c5ec097433/3864be6a21188144ffa99049e1c86192f31c7cd524c879c739988fca9c297d4a';
  const storageRedirect = (
    location = `${STORAGE_BASE}?response-content-type=text%2Fcsv%3B+charset%3Dutf-8&Expires=1798868013&Signature=fake`,
    headers: Record<string, string> = {},
  ) =>
    new Response(null, {
      status: 302,
      headers: { location, 'x-repo-commit': COMMIT, ...headers },
    });

  it('reads an LFS text file up to 16 MiB, normalizes CRLF, and caches follow-up parts', async () => {
    const csv = 'interaction_type,pct\r\ndirective,22.56\r\nfeedback loop,12.04\r\n';
    const csvBytes = new TextEncoder().encode(csv).byteLength;
    hub.answer(`${RAW}/data/metrics.csv`, file(pointer(csvBytes)));
    hub.answer(
      `/example-org/example-model/resolve/${COMMIT}/data/metrics.csv`,
      storageRedirect(undefined, { 'x-linked-size': String(csvBytes) }),
    );
    hub.answer(
      STORAGE_BASE,
      new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8' } }),
    );

    const first = await read({ path: 'data/metrics.csv', max_chars: 21 });
    expect(first).toStrictEqual({
      ...REPO,
      revision: 'main',
      path: 'data/metrics.csv',
      commit: COMMIT,
      total_chars: 57,
      offset: 0,
      text: 'interaction_type,pct\n',
      next_offset: 21,
      notice: `Characters 0 to 21 of 57. For the next part, call hfhub_read_file with the same path, revision set to ${COMMIT}, and offset set to 21.`,
    });
    const second = await read({ path: 'data/metrics.csv', offset: 21 });
    expect(second.text).toBe('directive,22.56\nfeedback loop,12.04\n');
    expect(hub.requests()).toHaveLength(3);
  });

  it('reads an LFS text file in a renamed repository, preserving requested_id and commit', async () => {
    const body = '{"model_type":"gpt2"}\n';
    hub.answer(
      '/gpt2/raw/main/tokenizer.json',
      redirectTo('/openai-community/gpt2/raw/main/tokenizer.json'),
    );
    hub.answer('/openai-community/gpt2/raw/main/tokenizer.json', file(pointer(body.length)));
    hub.answer(`/openai-community/gpt2/resolve/${COMMIT}/tokenizer.json`, storageRedirect());
    hub.answer(STORAGE_BASE, new Response(body));

    expect(await read({ repo_id: 'gpt2', path: 'tokenizer.json' })).toMatchObject({
      repo_id: 'openai-community/gpt2',
      requested_id: 'gpt2',
      commit: COMMIT,
      text: body,
    });
    expect(hub.requests()).toHaveLength(4);
  });

  it('returns literal LFS pointer text stored inside LFS without looping', async () => {
    const literal = pointer(42, 'bb'.repeat(32));
    hub.answer(`${RAW}/example-pointer.txt`, file(pointer(literal.length)));
    hub.answer(
      `/example-org/example-model/resolve/${COMMIT}/example-pointer.txt`,
      storageRedirect(),
    );
    hub.answer(STORAGE_BASE, new Response(literal));

    expect((await read({ path: 'example-pointer.txt' })).text).toBe(literal);
    expect(hub.requests()).toHaveLength(3);
  });

  it('refuses a binary file stored in LFS with not_text and the resolved byte size', async () => {
    const binary = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff]);
    hub.answer(`${RAW}/pytorch_model.bin`, file(pointer(binary.byteLength)));
    hub.answer(`/example-org/example-model/resolve/${COMMIT}/pytorch_model.bin`, storageRedirect());
    hub.answer(
      STORAGE_BASE,
      new Response(binary, { headers: { 'content-type': 'application/octet-stream' } }),
    );

    const failure = await failTool(readFile, { ...REPO, path: 'pytorch_model.bin' });
    expectFailure(failure, refused('not_text'));
    for (const surface of [failure.message, failure.text]) {
      expect(surface).toContain('binary');
      expect(surface).toContain(`${binary.byteLength} bytes`);
    }
    expect(hub.requests()).toHaveLength(3);
  });

  it.each([
    ['a pointer', pointer(548_105_171)],
    ['a pointer without a final line break', pointer(548_105_171).trimEnd()],
    ['one byte over 16 MiB', pointer(16 * MIB + 1)],
  ])(
    'refuses an LFS file over 16 MiB in one request with file_too_large: %s',
    async (_case, rawPointer) => {
      const size = /size (\d+)/.exec(rawPointer)?.[1] ?? '';
      hub.answer(`${RAW}/onnx/model.safetensors`, file(rawPointer));
      const failure = await failTool(readFile, { ...REPO, path: 'onnx/model.safetensors' });
      expectFailure(failure, refused('file_too_large'));
      for (const surface of [failure.message, failure.text]) {
        expect(surface).toContain(size);
        expect(surface).toContain(SHA256);
        expect(surface).toContain('16 MiB');
      }
      expect(hub.requests()).toHaveLength(1);
    },
  );

  it('maps a storage-host 403 or 404 to ServiceUnavailable rather than a repo or path reason', async () => {
    hub.answer(`${RAW}/data.csv`, file(pointer(10)));
    hub.answer(`/example-org/example-model/resolve/${COMMIT}/data.csv`, storageRedirect());
    hub.answer(
      STORAGE_BASE,
      new Response('Access Denied', { status: 403, headers: { 'x-error-code': 'GatedRepo' } }),
    );
    const failure = await failTool(readFile, { ...REPO, path: 'data.csv' });
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.reason).toBeUndefined();
    expect(failure.data.retryable).toBe(false);
  });

  it.each<[string, number[], string]>([
    ['the first bytes of a PNG', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'],
    ['a NUL in what is otherwise ASCII', [0x61, 0x00, 0x62], 'text/plain'],
    ['UTF-16 with a byte order mark', [0xff, 0xfe, 0x61, 0x00], 'text/plain'],
    ['UTF-16 without one', [0x61, 0x00, 0x62, 0x00], 'text/plain'],
    ['Latin-1', [0x63, 0x61, 0x66, 0xe9], 'text/plain'],
    ['a character cut off at the end', [0x61, 0xf0, 0x9f, 0x98], 'text/plain'],
    ['an overlong encoding', [0xc0, 0xaf], 'text/plain'],
    ['a surrogate written in UTF-8', [0xed, 0xa0, 0x80], 'text/plain'],
  ])('are refused as binary, with their size: %s', async (_case, bytes, contentType) => {
    hub.answer(`${RAW}/a.bin`, file(new Uint8Array(bytes), contentType));
    const failure = await failTool(readFile, { ...REPO, path: 'a.bin' });
    expectFailure(failure, refused('not_text'));
    for (const surface of [failure.message, failure.text]) {
      expect(surface).toContain('binary');
      expect(surface).toContain(`${bytes.length} bytes`);
    }
  });

  it('are refused even when the part asked for would be text', async () => {
    hub.answer(`${RAW}/a.bin`, file(new Uint8Array([0x61, 0x62, 0x00])));
    const failure = await failTool(readFile, { ...REPO, path: 'a.bin', max_chars: 1 });
    expectFailure(failure, refused('not_text'));
  });
});

describe('files too large to read', () => {
  /** A body of `sizeBytes` bytes, sent in pieces of 1 MiB. */
  const stream = (sizeBytes: number) => {
    let left = sizeBytes;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const piece = Math.min(left, MIB);
        controller.enqueue(new Uint8Array(piece).fill(0x61));
        left -= piece;
        if (left === 0) controller.close();
      },
    });
  };

  it('start above 16 MiB', async () => {
    const data = await readBody(stream(16 * MIB), { offset: 16 * MIB - 2 });
    expect(data).toMatchObject({ text: 'aa', total_chars: 16 * MIB });
  });

  it('fail, whatever part was asked for, and are not requested again', async () => {
    hub.answer(`${RAW}/file.txt`, file(stream(16 * MIB + 1)));
    const failure = await failTool(readFile, { ...REPO, path: 'file.txt', max_chars: 10 });
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.retryable).toBe(false);
    expect(failure.text).toMatch(/too large/);
    expect(hub.requests()).toHaveLength(1);
  });
  it('fails with non-retryable ServiceUnavailable when a resolved LFS stream exceeds 16 MiB', async () => {
    const sha256 = 'aa'.repeat(32);
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/oversized';
    hub.answer(
      `${RAW}/big.txt`,
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize 100\n`),
    );
    hub.answer(
      `/example-org/example-model/resolve/${COMMIT}/big.txt`,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.answer(cdnBase, new Response(stream(16 * MIB + 1)));
    const failure = await failTool(readFile, { ...REPO, path: 'big.txt', max_chars: 10 });
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.retryable).toBe(false);
    expect(failure.text).toMatch(/too large/);
    expect(hub.requests()).toHaveLength(3);
  });
});

describe('gated repositories', () => {
  const RESOLVE = '/example-org/example-model/resolve/main';

  it.each(['README.md', '/README.md'])(
    'give their README, written %s, from its public address',
    async (path) => {
      hub.answer(`${RAW}/README.md`, recorded('gatedFile'));
      hub.answer(`${RESOLVE}/README.md`, file('# Card\n'));
      expect(await read({ path })).toStrictEqual({
        ...REPO,
        revision: 'main',
        path: 'README.md',
        commit: COMMIT,
        total_chars: 7,
        offset: 0,
        text: '# Card\n',
      });
    },
  );

  it('give later parts of the README without another request', async () => {
    hub.answer(`${RAW}/README.md`, recorded('gatedFile'));
    hub.answer(`${RESOLVE}/README.md`, file('0123456789'));
    await read({ path: 'README.md', max_chars: 4 });
    expect((await read({ path: 'README.md', offset: 4 })).text).toBe('456789');
    expect(hub.requests()).toHaveLength(2);
  });

  it('give the README when its public address redirects to where the Hub keeps it', async () => {
    const kept = `/api/resolve-cache/models/example-org/example-model/${COMMIT}/README.md`;
    hub.answer(`${RAW}/README.md`, recorded('gatedFile'));
    hub.answer(`${RESOLVE}/README.md`, redirectTo(`${kept}?etag=%22a%22`));
    hub.answer(kept, file('# Card\n'));
    const data = await read({ path: 'README.md' });
    expect(data).toMatchObject({ ...REPO, commit: COMMIT, text: '# Card\n' });
    expect(data).not.toHaveProperty('requested_id');
  });

  it('keep an old ID as sent, since the public address does not name the current one', async () => {
    hub.answer('/old/name/raw/main/README.md', redirectTo('/new/name/raw/main/README.md'));
    hub.answer('/new/name/raw/main/README.md', recorded('gatedFile'));
    hub.answer('/old/name/resolve/main/README.md', file('# Card\n'));
    const data = await read({ repo_id: 'old/name', path: 'README.md' });
    expect(data.repo_id).toBe('old/name');
    expect(data).not.toHaveProperty('requested_id');
  });

  it.each(['LICENSE', 'docs/README.md', 'readme.md', 'README'])(
    'refuse %s without trying another address',
    async (path) => {
      hub.answer(`${RAW}/${path}`, recorded('gatedFile'));
      const failure = await failTool(readFile, { ...REPO, path });
      expectFailure(failure, refused('repo_gated'));
      expect(failure.text).not.toMatch(/log in|authenticated/i);
      expect(hub.requests()).toHaveLength(1);
    },
  );

  it.each([
    ['path_not_found', 'entryNotFoundFile'],
    ['revision_not_found', 'revisionNotFoundFile'],
  ] as const)('give %s when the public address says so', async (reason, answer) => {
    hub.answer(`${RAW}/README.md`, recorded('gatedFile'));
    hub.answer(`${RESOLVE}/README.md`, recorded(answer));
    expectFailure(await failTool(readFile, { ...REPO, path: 'README.md' }), refused(reason));
  });

  it('give a gated README stored in LFS via storage redirect and preserve commit', async () => {
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/gated/readme';
    hub.answer(`${RAW}/README.md`, recorded('gatedFile'));
    hub.answer(
      `${RESOLVE}/README.md`,
      new Response(null, {
        status: 302,
        headers: {
          location: `${cdnBase}?sig=1`,
          'x-repo-commit': COMMIT,
          'x-linked-size': '14',
        },
      }),
    );
    hub.answer(cdnBase, new Response('# Gated LFS\r\n'));
    expect(await read({ path: 'README.md' })).toStrictEqual({
      ...REPO,
      revision: 'main',
      path: 'README.md',
      commit: COMMIT,
      total_chars: 12,
      offset: 0,
      text: '# Gated LFS\n',
    });
    expect(hub.requests()).toHaveLength(3);
  });

  it('refuse a gated README stored in LFS over 16 MiB with file_too_large before hitting storage', async () => {
    const sha256 = 'ee'.repeat(32);
    const big = 16 * MIB + 1;
    hub.answer(`${RAW}/README.md`, recorded('gatedFile'));
    hub.answer(
      `${RESOLVE}/README.md`,
      new Response(null, {
        status: 302,
        headers: {
          location: 'https://us.aws.cdn.hf.co/xet-bridge-us/gated/huge?sig=1',
          'x-repo-commit': COMMIT,
          'x-linked-size': String(big),
          'x-linked-etag': `"${sha256}"`,
        },
      }),
    );
    const failure = await failTool(readFile, { ...REPO, path: 'README.md' });
    expectFailure(failure, refused('file_too_large'));
    expect(failure.text).toContain(String(big));
    expect(failure.text).toContain(sha256);
    expect(hub.requests()).toHaveLength(2);
  });
});

describe('failures', () => {
  it.each([
    'not a repo',
    '',
    'a/b/c',
    'a--b',
    '../b',
    'a/..',
    '%2e%2e/b',
    'a/b.git',
    'datasets/a/b',
    'https://huggingface.co/datasets/a/b',
    'https://huggingface.co/a/b/blob/main/config.json',
    'https://example.com/a/b',
    'x'.repeat(301),
  ])('give invalid_repo_id for %j, without a request', async (repo_id) => {
    const failure = await failTool(readFile, { repo_type: 'model', repo_id, path: 'a.txt' });
    expectFailure(failure, refused('invalid_repo_id'));
    expect(hub.requests()).toEqual([]);
  });

  it('name both types when an ID belongs to the other one', async () => {
    const args = { repo_type: 'model', repo_id: 'datasets/a/b', path: 'a.txt' };
    const { message } = await failTool(readFile, args);
    expect(message.replace('datasets/a/b', '')).toMatch(/dataset.*model|model.*dataset/);
  });

  it.each([
    'a b',
    'a..b',
    '../main',
    '/main',
    'main/',
    'a//b',
    'main.lock',
    'main.',
    '.main',
    'a/.b',
    'a@{1}',
    'HEAD~1',
    'HEAD^',
    'a:b',
    'a?',
    'a*',
    'a[b',
    'a\\b',
    'a\u0000b',
    'a\ud800',
    'x'.repeat(256),
  ])('give invalid_revision for %j, without a request', async (revision) => {
    const failure = await failTool(readFile, { ...REPO, path: 'a.txt', revision });
    expectFailure(failure, refused('invalid_revision'));
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    '',
    ' ',
    '/',
    '//',
    '//a.txt',
    'a//b.txt',
    './a.txt',
    'a/./b.txt',
    '..',
    '../a.txt',
    'a/../../b.txt',
    'a/..',
    'a\nb.txt',
    'a\u0000.txt',
    'a\u007f.txt',
    'a\ud800.txt',
    'x'.repeat(1_025),
  ])('give invalid_path for %j, without a request', async (path) => {
    const failure = await failTool(readFile, { ...REPO, path });
    expectFailure(failure, refused('invalid_path'));
    expect(hub.requests()).toEqual([]);
  });

  it('give repo_not_found for a missing or private repository, without speaking of a login', async () => {
    hub.answer(`${RAW}/a.txt`, recorded('repoNotFound'));
    const failure = await failTool(readFile, { ...REPO, path: 'a.txt' });
    expectFailure(failure, refused('repo_not_found'));
    expect(failure.message).toContain('example-org/example-model');
    expect(failure.text).not.toMatch(/username|password|token|log in/i);
  });

  it('give repo_disabled', async () => {
    const headers = { 'x-error-message': 'Access to this resource is disabled.' };
    hub.answer(`${RAW}/a.txt`, new Response('', { status: 403, headers }));
    const failure = await failTool(readFile, { ...REPO, path: 'a.txt' });
    expectFailure(failure, refused('repo_disabled'));
  });

  it('give revision_not_found, naming the revision', async () => {
    hub.answer('/example-org/example-model/raw/nope/a.txt', recorded('revisionNotFoundFile'));
    const failure = await failTool(readFile, { ...REPO, path: 'a.txt', revision: 'nope' });
    expectFailure(failure, refused('revision_not_found'));
    expect(failure.message).toContain('nope');
  });

  it.each(['onnx', 'missing.txt', HOSTILE_NAME])(
    'give path_not_found for a folder or a missing file, naming it: %s',
    async (path) => {
      hub.answer(`${RAW}/${encodeURIComponent(path)}`, recorded('entryNotFoundFile'));
      const failure = await failTool(readFile, { ...REPO, path });
      expectFailure(failure, refused('path_not_found'));
      expect(failure.message).toContain(path);
      expect(readMarkdown(failure.text)[0]?.text).toBe(`Error: ${failure.message}`);
    },
  );

  it('give rate_limited with the wait the Hub names', async () => {
    hub.answer(`${RAW}/a.txt`, quotaSpent(118));
    const failure = await failTool(readFile, { ...REPO, path: 'a.txt' });
    expectFailure(failure, refused('rate_limited'));
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });

  it('are not kept: the same call reads the file once it is there', async () => {
    hub.answer(`${RAW}/a.txt`, recorded('entryNotFoundFile'), file('a'));
    await failTool(readFile, { ...REPO, path: 'a.txt' });
    expect((await read({ path: 'a.txt' })).text).toBe('a');
  });

  it('give the cancellation when the caller stops waiting', async () => {
    const controller = new AbortController();
    hub.answer(`${RAW}/a.txt`, () => {
      controller.abort();
      return file('a');
    });
    const { code } = await failTool(
      readFile,
      { ...REPO, path: 'a.txt' },
      { signal: controller.signal },
    );
    expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
