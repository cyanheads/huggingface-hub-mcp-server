/**
 * @fileoverview Tests for the one call site of huggingface.co and its dataset viewer, run over a scripted `fetch`: URL building, headers, redirects, the body limit, parsing, every row of the status table, retries and deadlines, pacing, cancellation, and the rule that sends a request again without `HF_TOKEN`. Expected values come from the Services section of docs/design.md.
 * @module tests/services/huggingface-hub/http.test
 */

import { inspect } from 'node:util';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AnswerReader,
  buildHubUrl,
  HubHttp,
  type HubRequest,
  readJson,
} from '@/services/huggingface-hub/http.js';
import { ModelSchema } from '@/services/huggingface-hub/schemas.js';
import type { RepoRef } from '@/services/huggingface-hub/types.js';
import viewer from '../../fixtures/huggingface-hub/dataset-viewer.json' with { type: 'json' };
import errors from '../../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import {
  FAKE_TOKEN,
  hang,
  type Reply,
  scriptHub,
  UNPRIVILEGED_IDENTITY,
  unreachable,
} from '../../helpers/hub-fetch.js';

const hub = scriptHub();

const NOW = new Date('2026-12-22T12:00:00Z');
const MIB = 1024 * 1024;
const WHOAMI = '/api/whoami-v2';

const repo: RepoRef = { type: 'model', id: 'example-org/example-model' };

const SEARCH: HubRequest = {
  operation: 'model search',
  quota: 'api',
  segments: ['api', 'models'],
  query: [['limit', '2']],
};
const SEARCH_PATH = '/api/models';

const RECORD: HubRequest = {
  operation: 'model record',
  quota: 'api',
  segments: ['api', 'models', 'example-org', 'example-model'],
  target: { repo },
};
const RECORD_PATH = '/api/models/example-org/example-model';

const TREE: HubRequest = {
  operation: 'file list',
  quota: 'api',
  segments: ['api', 'models', 'example-org', 'example-model', 'tree', 'v2', 'onnx'],
  target: { repo, path: 'onnx', revision: 'v2' },
};
const TREE_PATH = `${RECORD_PATH}/tree/v2/onnx`;

const FILE: HubRequest = {
  operation: 'file read',
  quota: 'files',
  segments: ['example-org', 'example-model', 'raw', 'v2', 'LICENSE'],
  target: { repo, path: 'LICENSE', revision: 'v2' },
};
const FILE_PATH = '/example-org/example-model/raw/v2/LICENSE';

const ACCOUNT: HubRequest = {
  account: 'example-user',
  operation: 'account lookup',
  quota: 'api',
  segments: ['api', 'users', 'example-user', 'overview'],
};
const ACCOUNT_PATH = '/api/users/example-user/overview';

const withCursor = (req: HubRequest): HubRequest => ({
  ...req,
  query: [...(req.query ?? []), ['cursor', 'abc']],
});

/** Reads a body as text. A request read with it never carries a token. */
const asText: AnswerReader<string> = {
  read: ({ body }) => new TextDecoder().decode(body),
};

/** Reads a search page the way the service does, with the header its cursor comes from. */
const asPage = {
  read: (answer) => ({
    link: answer.headers.get('link'),
    repos: readJson(answer, ModelSchema.array(), 'model search').map(
      ({ id, private: isPrivate }) =>
        isPrivate === undefined ? { id } : { id, private: isPrivate },
    ),
  }),
  repositories: ({ repos }) => repos,
} satisfies AnswerReader<{ link: string | null; repos: { id: string; private?: boolean }[] }>;

const client = (token?: string) => new HubHttp({ token, version: '1.2.3' });

/** A caller that never leaves. */
const patient = createMockContext();

const send = <T>(
  http: HubHttp,
  req: HubRequest,
  reader: AnswerReader<T>,
  signal?: AbortSignal,
): Promise<T> => http.request(req, reader, signal ? createMockContext({ signal }) : patient);

/** What a promise was rejected with. Handled at once, so a later step of the clock does not find it unhandled. */
const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    (value) => {
      throw new Error(`Expected a failure, got ${inspect(value)}`);
    },
    (error: unknown) => error,
  );

/** The error a request ends in, once the clock has passed the 30 seconds that every request is given. */
async function failureOf(promise: Promise<unknown>): Promise<McpError> {
  const rejection = rejectionOf(promise);
  await vi.advanceTimersByTimeAsync(30_000);
  const error = await rejection;
  if (error instanceof McpError) return error;
  throw error;
}

/** Lets everything that waits on no timer finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const respond = (status: number, headers: Record<string, string> = {}, body = 'the Hub says no') =>
  new Response(body, { status, headers });

const recorded = (name: keyof typeof errors): Response =>
  new Response(errors[name].body, {
    status: errors[name].status,
    headers: errors[name].headers as Record<string, string>,
  });

const redirectTo = (location: string) => respond(307, { location }, 'Temporary Redirect');

const times = (count: number, reply: Reply): Reply[] =>
  Array.from({ length: count }, (): Reply => reply);

const ok = new Response('ok');

/** Sends headers and part of a body, then nothing. The rest fails when the request is given up. */
const stall: Reply = ({ signal }) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('[{"id":'));
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    }),
  );

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('buildHubUrl', () => {
  it('encodes each segment on its own, so the slash of a revision becomes %2F', () => {
    expect(
      buildHubUrl(['api', 'datasets', 'a', 'b', 'tree', 'refs/convert/parquet', 'default']).href,
    ).toBe('https://huggingface.co/api/datasets/a/b/tree/refs%2Fconvert%2Fparquet/default');
  });

  it.each([
    ['a question mark', 'what?.md', '/what%3F.md'],
    ['a number sign', 'c#.md', '/c%23.md'],
    ['a space', 'my file.md', '/my%20file.md'],
    ['a percent sign, encoded dots included', '%2e%2e', '/%252e%252e'],
    ['a backslash', 'a\\b', '/a%5Cb'],
    ['text outside ASCII', String.fromCharCode(0xe9), '/%C3%A9'],
    ['dots within a name', '..config', '/..config'],
  ])('keeps %s inside its segment', (_case, segment, path) => {
    expect(buildHubUrl([segment]).href).toBe(`https://huggingface.co${path}`);
  });

  it('appends the query in order, repeated names included', () => {
    const query = [
      ['filter', 'license:mit'],
      ['filter', 'a&b=c'],
      ['expand[]', 'tags'],
    ] as const;
    expect(buildHubUrl(['api', 'models'], query).href).toBe(
      'https://huggingface.co/api/models?filter=license%3Amit&filter=a%26b%3Dc&expand%5B%5D=tags',
    );
  });

  it.each([['..'], ['.']])('refuses the segment %j, which URL parsing would resolve', (segment) => {
    expect(() => buildHubUrl(['api', 'models', segment, 'whoami-v2'])).toThrow(
      expect.objectContaining({ code: JsonRpcErrorCode.InternalError }),
    );
  });

  it('refuses before any request is sent', async () => {
    const error = await failureOf(
      send(client(), { ...FILE, segments: ['example-org', '..', 'raw'] }, asText),
    );
    expect(error.code).toBe(JsonRpcErrorCode.InternalError);
    expect(hub.requests).toEqual([]);
  });
});

describe('request headers', () => {
  it.each([
    ['API requests', RECORD, RECORD_PATH, 'application/json'],
    ['cards and files', FILE, FILE_PATH, 'text/plain'],
  ])('names this server and asks for the right type on %s', async (_case, req, path, accept) => {
    hub.on(path, ok);
    await send(client(), req, asText);
    const [sent] = hub.requests;
    expect(sent?.headers.get('user-agent')).toBe(
      'huggingface-hub-mcp-server/1.2.3 (+https://github.com/cyanheads/huggingface-hub-mcp-server)',
    );
    expect(sent?.headers.get('accept')).toBe(accept);
    expect(sent?.authorization).toBeUndefined();
  });
});

describe('answers', () => {
  it('returns what the reader made of the body', async () => {
    const body = `caf${String.fromCharCode(0xe9)}`;
    hub.on(FILE_PATH, new Response(body));
    expect(await client().request(FILE, asText, createMockContext())).toEqual(body);
  });

  it('gives the reader the response headers and the address', async () => {
    hub.on(FILE_PATH, respond(200, { 'x-repo-commit': 'abc123' }, 'ok'));
    const seen = await send(client(), FILE, {
      read: ({ headers, url }) => [headers.get('x-repo-commit'), url.href],
    });
    expect(seen).toEqual(['abc123', `https://huggingface.co${FILE_PATH}`]);
  });

  it('reads an empty body', async () => {
    hub.on(FILE_PATH, new Response(null));
    expect(await send(client(), FILE, asText)).toBe('');
  });
});

describe('redirects', () => {
  const addressOf: AnswerReader<string> = { read: ({ url }) => url.href };

  it('follows a same-site redirect that carries Retry-After', async () => {
    hub.on(RECORD_PATH, respond(307, { location: '/api/models/moved', 'retry-after': '60' }));
    hub.on('/api/models/moved', ok);
    expect(await send(client(), RECORD, addressOf)).toBe('https://huggingface.co/api/models/moved');
  });

  it('follows a renamed repository to its current address, query kept', async () => {
    hub.on('/api/models/gpt2', recorded('renamedRepo'));
    hub.on('/api/models/openai-community/gpt2', ok);
    const req: HubRequest = {
      ...RECORD,
      segments: ['api', 'models', 'gpt2'],
      query: [
        ['expand[]', 'downloads'],
        ['expand[]', 'tags'],
      ],
    };
    const address = new URL(await send(client(), req, addressOf));
    expect(address.origin + address.pathname).toBe(
      'https://huggingface.co/api/models/openai-community/gpt2',
    );
    expect(hub.requests.map(({ query }) => query)).toEqual([req.query, req.query]);
  });

  it.each([
    ['another site', 'https://elsewhere.example/model'],
    ['a subdomain', 'https://cdn.huggingface.co/model'],
    ['a name that starts like the Hub', 'https://huggingface.co.elsewhere.example/model'],
    ['another port', 'https://huggingface.co:8443/model'],
    ['plain HTTP', 'http://huggingface.co/model'],
    ['another scheme', 'ftp://huggingface.co/model'],
    ['no readable address', 'https://'],
  ])('fails when it leads to %s, and sends nothing there', async (_case, location) => {
    hub.on(RECORD_PATH, redirectTo(location));
    const error = await failureOf(send(client(), RECORD, asText));
    expect({ code: error.code, data: error.data }).toEqual({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(hub.requests.map(({ url }) => url)).toEqual([`https://huggingface.co${RECORD_PATH}`]);
  });

  it('classifies the answer of the address it ends on', async () => {
    hub.on(RECORD_PATH, redirectTo('/api/models/example-org/moved'));
    hub.on('/api/models/example-org/moved', respond(401));
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.data).toEqual({ reason: 'repo_not_found' });
  });

  it('follows five in a row', async () => {
    hub.on(RECORD_PATH, ...times(5, redirectTo(RECORD_PATH)), ok);
    await send(client(), RECORD, asText);
    expect(hub.requests).toHaveLength(6);
  });

  it('gives up on a loop without trying it a second time', async () => {
    hub.on(RECORD_PATH, ...times(6, redirectTo(RECORD_PATH)));
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
  });

  it('keeps the token on a redirect within the Hub', async () => {
    hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
    hub.on(SEARCH_PATH, redirectTo('/api/models-moved'));
    hub.on('/api/models-moved', Response.json([]));
    await send(client(FAKE_TOKEN), SEARCH, asPage);
    expect(hub.requests.map(({ authorization }) => authorization)).toEqual(
      times(3, ok).map(() => `Bearer ${FAKE_TOKEN}`),
    );
  });

  it('never sends the token to another site', async () => {
    hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
    hub.on(SEARCH_PATH, redirectTo('https://elsewhere.example/models'));
    const error = await failureOf(send(client(FAKE_TOKEN), SEARCH, asPage));
    expect(error.data).toEqual({ retryable: false });
    expect(
      hub.requests.map(({ authorization, url }) => [new URL(url).host, authorization]),
    ).toEqual([
      ['huggingface.co', `Bearer ${FAKE_TOKEN}`],
      ['huggingface.co', `Bearer ${FAKE_TOKEN}`],
    ]);
  });
});

describe('the 16 MiB body limit', () => {
  /** A body in chunks of 1 MiB, then `extra` bytes. */
  const chunked =
    (chunks: number, extra: number, cancel = (): void => undefined): Reply =>
    () => {
      let sent = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (sent < chunks) controller.enqueue(new Uint8Array(MIB));
            else if (sent === chunks && extra > 0) controller.enqueue(new Uint8Array(extra));
            else controller.close();
            sent += 1;
          },
          cancel,
        }),
      );
    };

  it('reads a body of exactly 16 MiB', async () => {
    hub.on(FILE_PATH, chunked(16, 0));
    expect(await send(client(), FILE, { read: ({ body }) => body.byteLength })).toBe(16_777_216);
  });

  it('refuses one byte more, once', async () => {
    hub.on(FILE_PATH, chunked(16, 1));
    const error = await failureOf(send(client(), FILE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests).toHaveLength(1);
  });

  it('stops reading there instead of taking the rest in', async () => {
    const cancelled = vi.fn();
    hub.on(FILE_PATH, chunked(Number.POSITIVE_INFINITY, 0, cancelled));
    const error = await failureOf(send(client(), FILE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});

describe('parsing', () => {
  const asSize: AnswerReader<number> = {
    read: (answer) => readJson(answer, z.object({ size: z.number() }), 'folder size').size,
  };

  it.each([
    ['an HTML page', '<!doctype html><title>Hugging Face</title>'],
    ['JSON cut short', '{"size":'],
    ['an empty body', ''],
  ])('tries again after %s with status 200', async (_case, body) => {
    hub.on(TREE_PATH, new Response(body), Response.json({ size: 7 }));
    const size = send(client(), TREE, asSize);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await size).toBe(7);
  });

  it('fails as ServiceUnavailable when the second answer is not JSON either', async () => {
    hub.on(TREE_PATH, ...times(2, new Response('<!doctype html>')));
    const error = await failureOf(send(client(), TREE, asSize));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('folder size');
    expect(error.message).not.toContain('doctype');
  });

  it.each([
    ['a field of the wrong type', { size: 'large' }],
    ['a missing field', {}],
    ['null', null],
  ])('does not try again after JSON with %s, and names the operation', async (_case, body) => {
    hub.on(TREE_PATH, Response.json(body));
    const error = await failureOf(send(client(), TREE, asSize));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(error.message).toContain('folder size');
    expect(hub.requests).toHaveLength(1);
  });
});

describe('status classification', () => {
  const { NotFound, Forbidden, ValidationError, InternalError } = JsonRpcErrorCode;
  const DISABLED = { 'x-error-message': 'Access to this resource is disabled.' };

  /** One reason from the table, as the caller gets it. */
  interface Row {
    code: JsonRpcErrorCode;
    from: () => Response;
    name: string;
    path: string;
    reason: string;
    req: HubRequest;
  }

  const rows: Row[] = [
    {
      name: '401 without a code on a repository request',
      req: RECORD,
      path: RECORD_PATH,
      from: () => respond(401, { 'x-error-message': 'Invalid username or password.' }),
      code: NotFound,
      reason: 'repo_not_found',
    },
    {
      name: '401 without a code on a file request, as recorded',
      req: FILE,
      path: FILE_PATH,
      from: () => recorded('repoNotFound'),
      code: NotFound,
      reason: 'repo_not_found',
    },
    {
      name: '401 RepoNotFound',
      req: RECORD,
      path: RECORD_PATH,
      from: () => respond(401, { 'x-error-code': 'RepoNotFound' }),
      code: NotFound,
      reason: 'repo_not_found',
    },
    {
      name: '404 RepoNotFound',
      req: RECORD,
      path: RECORD_PATH,
      from: () => respond(404, { 'x-error-code': 'RepoNotFound' }),
      code: NotFound,
      reason: 'repo_not_found',
    },
    {
      name: '401 GatedRepo on an API request, as recorded',
      req: TREE,
      path: TREE_PATH,
      from: () => recorded('gatedRefs'),
      code: Forbidden,
      reason: 'repo_gated',
    },
    {
      name: '401 GatedRepo on a file, as recorded',
      req: FILE,
      path: FILE_PATH,
      from: () => recorded('gatedFile'),
      code: Forbidden,
      reason: 'repo_gated',
    },
    {
      name: '403 GatedRepo',
      req: FILE,
      path: FILE_PATH,
      from: () => respond(403, { 'x-error-code': 'GatedRepo' }),
      code: Forbidden,
      reason: 'repo_gated',
    },
    {
      name: '403 with the disabled message and no code',
      req: RECORD,
      path: RECORD_PATH,
      from: () => respond(403, DISABLED),
      code: Forbidden,
      reason: 'repo_disabled',
    },
    {
      name: '403 with the disabled message beside a code',
      req: RECORD,
      path: RECORD_PATH,
      from: () => respond(403, { ...DISABLED, 'x-error-code': 'GatedRepo' }),
      code: Forbidden,
      reason: 'repo_disabled',
    },
    {
      name: '404 RevisionNotFound on a tree, as recorded',
      req: TREE,
      path: TREE_PATH,
      from: () => recorded('revisionNotFoundTree'),
      code: NotFound,
      reason: 'revision_not_found',
    },
    {
      name: '404 RevisionNotFound on a file, as recorded',
      req: FILE,
      path: FILE_PATH,
      from: () => recorded('revisionNotFoundFile'),
      code: NotFound,
      reason: 'revision_not_found',
    },
    {
      name: '404 RevisionNotFound on a request with a cursor',
      req: withCursor(TREE),
      path: TREE_PATH,
      from: () => recorded('revisionNotFoundTree'),
      code: NotFound,
      reason: 'revision_not_found',
    },
    {
      name: '400 on a search with a cursor, as recorded',
      req: withCursor(SEARCH),
      path: SEARCH_PATH,
      from: () => recorded('invalidSearchCursor'),
      code: ValidationError,
      reason: 'invalid_cursor',
    },
    {
      name: '400 on a search by an unknown inference provider, as recorded',
      req: { ...SEARCH, query: [['inference_provider', 'zzz']] },
      path: SEARCH_PATH,
      from: () => recorded('unknownProvider'),
      code: ValidationError,
      reason: 'unknown_inference_provider',
    },
    {
      name: '400 on a tree with a cursor, as recorded',
      req: withCursor(TREE),
      path: TREE_PATH,
      from: () => recorded('invalidTreeCursor'),
      code: ValidationError,
      reason: 'invalid_cursor',
    },
    {
      name: '404 EntryNotFound on a tree with a cursor of another repository, as recorded',
      req: withCursor(TREE),
      path: TREE_PATH,
      from: () => recorded('treeCursorOfAnotherRepo'),
      code: ValidationError,
      reason: 'invalid_cursor',
    },
    {
      name: '404 EntryNotFound on a tree, as recorded',
      req: TREE,
      path: TREE_PATH,
      from: () => recorded('entryNotFoundTree'),
      code: NotFound,
      reason: 'path_not_found',
    },
    {
      name: '404 EntryNotFound on a file, as recorded',
      req: FILE,
      path: FILE_PATH,
      from: () => recorded('entryNotFoundFile'),
      code: NotFound,
      reason: 'path_not_found',
    },
    {
      name: '404 without a code on an organization, as recorded',
      req: ACCOUNT,
      path: ACCOUNT_PATH,
      from: () => recorded('organizationNotFound'),
      code: NotFound,
      reason: 'account_not_found',
    },
    {
      name: '404 without a code on a user, as recorded',
      req: ACCOUNT,
      path: ACCOUNT_PATH,
      from: () => recorded('userNotFound'),
      code: NotFound,
      reason: 'account_not_found',
    },
  ];

  it.each(rows)('$name is $reason', async ({ req, path, from, code, reason }) => {
    hub.on(path, from());
    const error = await failureOf(send(client(), req, asText));
    expect(error.code).toBe(code);
    expect(error.data).toEqual({ reason });
    // The Hub's own words stay out of the message, and the original error is kept as the cause.
    expect(error.message).not.toContain(await from().text());
    expect(error.cause).toBeInstanceOf(McpError);
    expect(hub.requests).toHaveLength(1);
  });

  it('a 400 without a cursor is an InternalError, since the server built the request', async () => {
    hub.on(SEARCH_PATH, recorded('refusedParameter'));
    const error = await failureOf(send(client(), SEARCH, asText));
    expect(error.code).toBe(InternalError);
    expect(error.data?.reason).toBeUndefined();
    expect(error.message).not.toContain('mainSize');
    expect(hub.requests).toHaveLength(1);
  });

  describe('a 400 on a search by inference provider', () => {
    const by = (providers: string): HubRequest => ({
      ...SEARCH,
      query: [...(SEARCH.query ?? []), ['inference_provider', providers]],
    });
    const failed = async (req: HubRequest, answer: Response) => {
      hub.on(SEARCH_PATH, answer);
      const error = await failureOf(send(client(), req, asText));
      expect(hub.requests).toHaveLength(1);
      return error;
    };
    const saying = (message: string) => respond(400, { 'x-error-message': message });

    it.each([
      ['alone', by('zzz')],
      ['with a cursor', withCursor(by('zzz'))],
    ])('lists what the Hub takes, and all, for a name it does not know: %s', async (_case, req) => {
      const error = await failed(req, recorded('unknownProvider'));
      expect(error.code).toBe(ValidationError);
      expect(error.data).toEqual({ reason: 'unknown_inference_provider' });
      expect(error.message).toBe(
        'Hugging Face has no inference provider "zzz". The names it takes include baseten, cohere, cerebras, deepinfra, fal-ai, featherless-ai, fireworks-ai, groq, hf-inference, novita, nscale, openrouter, ovhcloud, publicai, replicate, scaleway, together, wavespeed, zai-org, cloudflare, featherless, fireworks, z-ai, digitalocean, coreweave, nebius, parasail, perplexity, primeintellect, amazon-bedrock, deepseek, liquid, mistral, moonshotai, reka, tencent, and all for any of them.',
      );
    });

    it('names each unknown one once, though the Hub repeats its list for every one', async () => {
      const list = 'Invalid option: expected one of "cohere"|"fal-ai"';
      const error = await failed(
        by('fal,cohere,cerebra'),
        saying(`* ${list} * at [0] * ${list} * at [2]`),
      );
      expect(error.message).toBe(
        'Hugging Face has no inference provider "fal", "cerebra". The names it takes include cohere, fal-ai, and all for any of them.',
      );
    });

    it.each([
      ['no list', '* Invalid option * at [0]'],
      ['another wording', 'Unknown inference provider "zzz", see "groq"'],
      ['names of another form', 'Invalid option: expected one of "Fal AI"|"<b>"|"x y"'],
      ['a list that has the name', 'Invalid option: expected one of "zzz"|"groq" * at [0]'],
    ])('says only what is certain when the message has %s', async (_case, message) => {
      const error = await failed(withCursor(by('zzz')), saying(message));
      expect(error.code).toBe(ValidationError);
      expect(error.data).toEqual({ reason: 'unknown_inference_provider' });
      expect(error.message).toBe('Hugging Face did not accept the inference provider "zzz".');
    });

    it('does not offer all when all is what the Hub refuses', async () => {
      const error = await failed(by('all'), recorded('unknownProvider'));
      expect(error.data).toEqual({ reason: 'unknown_inference_provider' });
      expect(error.message).toBe('Hugging Face did not accept the inference provider "all".');
    });

    it.each([
      ['a name that never ends', (length: number) => `expected one of "${'a'.repeat(length)}`],
      ['quotes alone', (length: number) => `expected one of ${'"'.repeat(length)}`],
      ['names alone', (length: number) => `expected one of ${'"a"|'.repeat(length / 4)}`],
      ['the same words again', (length: number) => 'expected one of '.repeat(length / 16)],
    ])('reads a message in time linear in its length: %s', { timeout: 0 }, async (_case, text) => {
      const cpuMs = async (length: number) => {
        const message = `Invalid option: ${text(length)}`;
        const runs: number[] = [];
        for (let run = 0; run < 5; run += 1) {
          hub.on(SEARCH_PATH, saying(message));
          const before = process.threadCpuUsage();
          const error = await failureOf(send(client(), by('zzz'), asText));
          const { system, user } = process.threadCpuUsage(before);
          expect(error.data).toEqual({ reason: 'unknown_inference_provider' });
          runs.push((system + user) / 1_000);
        }
        return Math.min(...runs);
      };
      const first = await cpuMs(5_000);
      let last = first;
      for (let length = 10_000; length <= 320_000; length *= 2) last = await cpuMs(length);
      expect(last / Math.max(first, 0.1)).toBeLessThan(256);
    });

    it('is still invalid_cursor when the Hub refuses the cursor', async () => {
      const error = await failed(withCursor(by('groq')), recorded('invalidSearchCursor'));
      expect(error.code).toBe(ValidationError);
      expect(error.data).toEqual({ reason: 'invalid_cursor' });
    });

    it.each([
      ['a field, which it words as it does a provider', () => recorded('refusedField')],
      ['a sort', () => recorded('refusedParameter')],
      ['something it does not name', () => respond(400)],
    ])('is still an InternalError when the Hub refuses %s', async (_case, answer) => {
      for (const req of [by('groq'), withCursor(by('groq'))]) {
        hub.on(SEARCH_PATH, answer());
        const error = await failureOf(send(client(), req, asText));
        expect(error.code).toBe(InternalError);
        expect(error.data?.reason).toBeUndefined();
      }
      expect(hub.requests).toHaveLength(2);
    });

    it('is never about a provider when the request names none', async () => {
      const error = await failed(SEARCH, recorded('unknownProvider'));
      expect(error.code).toBe(InternalError);
    });
  });

  it.each([
    [408, JsonRpcErrorCode.Timeout],
    [504, JsonRpcErrorCode.Timeout],
    [500, JsonRpcErrorCode.ServiceUnavailable],
    [502, JsonRpcErrorCode.ServiceUnavailable],
    [503, JsonRpcErrorCode.ServiceUnavailable],
    [599, JsonRpcErrorCode.ServiceUnavailable],
  ])('a %i is tried again once and then fails with code %i', async (status, code) => {
    hub.on(RECORD_PATH, ...times(2, respond(status)));
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.code).toBe(code);
    expect(error.data?.reason).toBeUndefined();
    expect(error.message).not.toContain('the Hub says no');
    expect(hub.requests).toHaveLength(2);
  });

  it.each([undefined, '60', 'Tue, 22 Dec 2026 12:01:00 GMT', 'invalid'])(
    'classifies a 503 without forwarding upstream fields for Retry-After %s',
    async (wait) => {
      const headers = {
        'x-error-message': 'internal detail',
        ...(wait && { 'retry-after': wait }),
      };
      hub.on(RECORD_PATH, ...times(2, respond(503, headers)));
      const error = await failureOf(send(client(), RECORD, asText));
      expect(error.message).toContain(
        'Hugging Face failed to answer the model record request (HTTP 503).',
      );
      expect(error.data).toEqual({ retryAttempts: 2, operation: 'model record' });
    },
  );

  it('a 501 is a ServiceUnavailable that is not tried again', async () => {
    hub.on(RECORD_PATH, respond(501));
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
  });

  it.each([
    ['401 on a search', SEARCH, SEARCH_PATH, 401, JsonRpcErrorCode.Unauthorized],
    ['403 with another message', RECORD, RECORD_PATH, 403, JsonRpcErrorCode.Forbidden],
    ['404 without a code', RECORD, RECORD_PATH, 404, JsonRpcErrorCode.NotFound],
    ['404 on a search', SEARCH, SEARCH_PATH, 404, JsonRpcErrorCode.NotFound],
    ['401 on an account', ACCOUNT, ACCOUNT_PATH, 401, JsonRpcErrorCode.Unauthorized],
    ['403 on an account', ACCOUNT, ACCOUNT_PATH, 403, JsonRpcErrorCode.Forbidden],
    ['409', RECORD, RECORD_PATH, 409, JsonRpcErrorCode.Conflict],
    ['410', RECORD, RECORD_PATH, 410, JsonRpcErrorCode.InvalidRequest],
    ['422', RECORD, RECORD_PATH, 422, JsonRpcErrorCode.ValidationError],
    ['425', RECORD, RECORD_PATH, 425, JsonRpcErrorCode.Timeout],
  ])('anything else keeps the code of its status: %s', async (_case, req, path, status, code) => {
    hub.on(path, respond(status, { 'x-error-message': 'words of the Hub' }));
    const error = await failureOf(send(client(), req, asText));
    expect(error.code).toBe(code);
    expect(error.data).toEqual({ retryable: false });
    expect(error.message).not.toContain('words of the Hub');
    expect(hub.requests).toHaveLength(1);
  });

  it('says that a missing repository may also be private', async () => {
    hub.on(RECORD_PATH, respond(401));
    const { message } = await failureOf(send(client(), RECORD, asText));
    expect(message).toContain('model example-org/example-model');
    expect(message).toContain('missing');
    expect(message).toContain('private');
  });

  it('names the path and the revision that were not found', async () => {
    hub.on(FILE_PATH, recorded('entryNotFoundFile'));
    const { message } = await failureOf(send(client(), FILE, asText));
    expect(message).toContain('"LICENSE"');
    expect(message).toContain('"v2"');
  });
});

describe('429 and retryAfter', () => {
  const RESETS_IN_118 = { ratelimit: '"api";r=0;t=118' };

  it.each([
    ['the RateLimit header', RESETS_IN_118, 118],
    ['the RateLimit header before Retry-After', { ...RESETS_IN_118, 'retry-after': '40' }, 118],
    ['Retry-After in seconds', { 'retry-after': '40' }, 40],
    ['Retry-After as a date', { 'retry-after': 'Tue, 22 Dec 2026 12:01:30 GMT' }, 90],
    ['an RFC 850 date', { 'retry-after': 'Tuesday, 22-Dec-26 12:01:30 GMT' }, 90],
    ['an asctime date', { 'retry-after': 'Tue Dec 22 12:01:30 2026' }, 90],
    ['Retry-After when RateLimit has no t', { ratelimit: '"api";r=0', 'retry-after': '40' }, 40],
  ])('takes retryAfter from %s', async (_case, headers, retryAfter) => {
    hub.on(RECORD_PATH, respond(429, headers));
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data).toEqual({ reason: 'rate_limited', retryAfter });
    expect(error.message).not.toContain('the Hub says no');
    expect(hub.requests).toHaveLength(1);
  });

  it.each(['0', 'Tue, 22 Dec 2026 11:59:00 GMT'])(
    'keeps the one-second minimum for %s',
    async (wait) => {
      hub.on(RECORD_PATH, ...times(2, respond(429, { 'retry-after': wait })));
      const error = await failureOf(send(client(), RECORD, asText));
      expect(error.data).toEqual({ reason: 'rate_limited', retryAfter: 1 });
    },
  );

  it('takes retryAfter from its own cooldown when the Hub names no wait', async () => {
    hub.on(RECORD_PATH, ...times(2, respond(429)));
    const rejection = rejectionOf(send(client(), RECORD, asText));
    // The first 429 closes the gate for the 2 s base, so the second attempt goes out then.
    await vi.advanceTimersByTimeAsync(1_999);
    expect(hub.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(hub.requests).toHaveLength(2);
    // The second in a row doubles it.
    expect(await rejection).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 4 },
    });
  });

  it('waits out a reset that is 10 seconds away, then tries again', async () => {
    hub.on(RECORD_PATH, respond(429, { ratelimit: '"api";r=0;t=10' }), ok);
    const answer = send(client(), RECORD, asText);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(hub.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBe('ok');
  });

  it('does not wait for a reset that is 11 seconds away', async () => {
    hub.on(RECORD_PATH, respond(429, { ratelimit: '"api";r=0;t=11' }));
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.data).toEqual({ reason: 'rate_limited', retryAfter: 11 });
    expect(hub.requests).toHaveLength(1);
  });

  it('holds back the requests after it until the quota resets, on the same quota only', async () => {
    const http = client();
    hub.on(RECORD_PATH, respond(429, RESETS_IN_118));
    const first = rejectionOf(send(http, RECORD, asText));
    await settle();
    expect(await first).toMatchObject({ data: { retryAfter: 118 } });

    // Nothing is scripted for the tree, so sending the request would fail the test.
    expect(await rejectionOf(send(http, TREE, asText))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 118 },
    });
    hub.on(FILE_PATH, ok);
    expect(await send(http, FILE, asText)).toBe('ok');

    await vi.advanceTimersByTimeAsync(118_000);
    hub.on(TREE_PATH, ok);
    expect(await send(http, TREE, asText)).toBe('ok');
  });

  /** Each request of a pair is paced as the other is, so the first one's 429 can hold the second back. */
  const pairs = {
    'an API request': { first: [RECORD, RECORD_PATH], second: [TREE, TREE_PATH] },
    'a file request': {
      first: [FILE, FILE_PATH],
      second: [
        { ...FILE, segments: ['example-org', 'example-model', 'raw', 'v2', 'NOTICE'] },
        '/example-org/example-model/raw/v2/NOTICE',
      ],
    },
  } satisfies Record<string, Record<'first' | 'second', [HubRequest, string]>>;

  it.each<[string, keyof typeof pairs]>([
    ['"search";r=0;t=118', 'an API request'],
    ['"resolvers";r=0;t=118', 'an API request'],
    ['"api";r=0;t=118', 'a file request'],
    ['"pages";r=0;t=118', 'a file request'],
  ])(
    'holds back nothing after RateLimit %s on %s, whose quota that is not',
    async (ratelimit, kind) => {
      const http = client();
      const { first, second } = pairs[kind];
      hub.on(first[1], respond(429, { ratelimit }));
      const error = await failureOf(send(http, first[0], asText));
      // The caller is told to wait all the same.
      expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(error.data).toEqual({ reason: 'rate_limited', retryAfter: 118 });
      expect(error.message).not.toContain('the Hub says no');
      expect(error.cause).toBeInstanceOf(McpError);
      hub.on(second[1], ok);
      expect(await send(http, second[0], asText)).toBe('ok');
    },
  );

  it.each<[string, Record<string, string>, keyof typeof pairs]>([
    ['names its own quota', { ratelimit: '"resolvers";r=0;t=118' }, 'a file request'],
    [
      'names its own quota among others',
      { ratelimit: '"api";r=0;t=118, "search";r=3;t=118' },
      'an API request',
    ],
    ['names no quota', { ratelimit: 'r=0;t=118' }, 'an API request'],
    ['is missing', { 'retry-after': '118' }, 'a file request'],
  ])('holds back the next request when RateLimit %s', async (_case, headers, kind) => {
    const http = client();
    const { first, second } = pairs[kind];
    hub.on(first[1], respond(429, headers));
    const first429 = rejectionOf(send(http, first[0], asText));
    await settle();
    const spent = { data: { reason: 'rate_limited', retryAfter: 118 } };
    expect(await first429).toMatchObject(spent);
    // Nothing is scripted for the second request, so sending it would fail the test.
    expect(await rejectionOf(send(http, second[0], asText))).toMatchObject(spent);
  });

  it('waits out a short reset of another quota alone, while other requests go through', async () => {
    const http = client();
    hub.on(RECORD_PATH, respond(429, { ratelimit: '"search";r=0;t=5', 'retry-after': '60' }), ok);
    hub.on(TREE_PATH, ok);
    const waiting = send(http, RECORD, asText);
    await settle();
    expect(await send(http, TREE, asText)).toBe('ok');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(hub.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await waiting).toBe('ok');
  });

  it('keeps its own backoff through a 429 on another quota', async () => {
    const http = client();
    hub.on(
      RECORD_PATH,
      respond(429),
      respond(429, { ratelimit: '"search";r=0;t=60' }),
      respond(429),
      ok,
    );
    const first = rejectionOf(send(http, RECORD, asText));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toMatchObject({ data: { retryAfter: 60 } });

    // The next one of its own is still the second in a row, so it waits 4 seconds and not 2.
    const second = send(http, RECORD, asText);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(hub.requests).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second).toBe('ok');
  });
});

describe('retries and deadlines', () => {
  it('tries again after a network error', async () => {
    hub.on(RECORD_PATH, unreachable, ok);
    const answer = send(client(), RECORD, asText);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answer).toBe('ok');
  });

  it('fails as ServiceUnavailable after a second network error, in its own words', async () => {
    hub.on(RECORD_PATH, unreachable, unreachable);
    const error = await failureOf(send(client(), RECORD, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('model record');
    expect(error.message).not.toContain('fetch failed');
  });

  it.each([408, 500, 503])('answers with the second attempt after a %i', async (status) => {
    hub.on(RECORD_PATH, respond(status), ok);
    const answer = send(client(), RECORD, asText);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answer).toBe('ok');
  });

  it.each([
    ['no answer', hang],
    ['a body that stops halfway', stall],
  ])('gives an attempt 15 seconds, then tries again: %s', async (_case, reply) => {
    hub.on(RECORD_PATH, reply, ok);
    const answer = send(client(), RECORD, asText);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(hub.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(hub.requests).toHaveLength(2);
    expect(await answer).toBe('ok');
  });

  it('gives a request 30 seconds in total', async () => {
    hub.on(RECORD_PATH, hang, hang);
    const settled = vi.fn();
    const rejection = rejectionOf(send(client(), RECORD, asText));
    void rejection.then(settled);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await rejection).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(hub.requests).toHaveLength(2);
  });
});

describe('cancellation', () => {
  const reason = new Error('the caller went away');

  it('sends nothing for a caller that has already left', async () => {
    const rejection = rejectionOf(send(client(), RECORD, asText, AbortSignal.abort(reason)));
    expect(await rejection).toBe(reason);
    expect(hub.requests).toEqual([]);
  });

  it('stops a request in flight and does not try it again', async () => {
    const caller = new AbortController();
    hub.on(RECORD_PATH, hang);
    const rejection = rejectionOf(send(client(), RECORD, asText, caller.signal));
    await settle();
    caller.abort(reason);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await rejection).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(hub.requests).toHaveLength(1);
  });

  it('stops a body in flight', async () => {
    const caller = new AbortController();
    hub.on(RECORD_PATH, stall);
    const rejection = rejectionOf(send(client(), RECORD, asText, caller.signal));
    await settle();
    caller.abort(reason);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await rejection).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(hub.requests).toHaveLength(1);
  });

  it('stops between two attempts, with the reason of the caller', async () => {
    const caller = new AbortController();
    hub.on(RECORD_PATH, respond(503));
    const rejection = rejectionOf(send(client(), RECORD, asText, caller.signal));
    await vi.advanceTimersByTimeAsync(100);
    caller.abort(reason);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await rejection).toBe(reason);
    expect(hub.requests).toHaveLength(1);
  });

  it('leaves the queue, with the reason of the caller', async () => {
    const http = client();
    const holding = new AbortController();
    const caller = new AbortController();
    hub.on(RECORD_PATH, ...times(4, hang));
    const held = Promise.allSettled(
      times(4, hang).map(() => send(http, RECORD, asText, holding.signal)),
    );
    const rejection = rejectionOf(send(http, TREE, asText, caller.signal));
    await settle();
    caller.abort(reason);
    expect(await rejection).toBe(reason);
    holding.abort();
    await held;
    expect(hub.requests).toHaveLength(4);
  });
});

describe('pacing', () => {
  /** Each quota: how a request spends it, and its limits per 30 and per 300 seconds. */
  const quotas = [
    {
      name: 'API requests without a token',
      req: SEARCH,
      path: SEARCH_PATH,
      perHalfMinute: 60,
      perWindow: 480,
      token: undefined,
    },
    {
      name: 'API requests with the token',
      req: SEARCH,
      path: SEARCH_PATH,
      perHalfMinute: 120,
      perWindow: 960,
      token: FAKE_TOKEN,
    },
    {
      name: 'cards and files',
      req: FILE,
      path: FILE_PATH,
      perHalfMinute: 300,
      perWindow: 2_900,
      token: undefined,
    },
  ];

  const page = Response.json([]);

  describe.each(quotas)('$name', ({ req, path, perHalfMinute, perWindow, token }) => {
    const ask = (http: HubHttp): Promise<unknown> =>
      token === undefined ? send(http, req, asText) : send(http, req, asPage);

    async function start(): Promise<HubHttp> {
      if (token !== undefined) hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
      return client(token);
    }

    async function spend(http: HubHttp, count: number): Promise<void> {
      hub.on(path, ...times(count, page));
      for (let sent = 0; sent < count; sent += 1) await ask(http);
    }

    it(`sheds request ${perHalfMinute + 1} within 30 seconds, without sending or retrying it`, async () => {
      const http = await start();
      await spend(http, perHalfMinute);
      const sent = hub.requests.length;
      const error = await failureOf(ask(http));
      expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(error.data).toEqual({ reason: 'rate_limited', retryAfter: 30 });
      expect(hub.requests).toHaveLength(sent);
    });

    it(`sheds request ${perWindow + 1} within 300 seconds`, async () => {
      const http = await start();
      let elapsedS = 0;
      for (let left = perWindow; left > 0; left -= perHalfMinute) {
        if (left < perWindow) {
          await vi.advanceTimersByTimeAsync(30_000);
          elapsedS += 30;
        }
        await spend(http, Math.min(left, perHalfMinute));
      }
      // The first requests leave the long window 300 seconds after they were sent.
      expect(await rejectionOf(ask(http))).toMatchObject({
        data: { reason: 'rate_limited', retryAfter: 300 - elapsedS },
      });
    });
  });

  it('queues a request that can go out within 10 seconds and sheds one that cannot', async () => {
    const http = client();
    hub.on(SEARCH_PATH, ...times(60, page));
    for (let sent = 0; sent < 60; sent += 1) await send(http, SEARCH, asText);

    await vi.advanceTimersByTimeAsync(19_999);
    expect(await rejectionOf(send(http, TREE, asText))).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 11 },
    });

    await vi.advanceTimersByTimeAsync(1);
    const queued = send(http, TREE, asText);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(hub.requests).toHaveLength(60);
    hub.on(TREE_PATH, ok);
    await vi.advanceTimersByTimeAsync(1);
    expect(await queued).toBe('ok');
  });

  it('lets a file request through when the API quota is spent', async () => {
    const http = client();
    hub.on(SEARCH_PATH, ...times(60, page));
    for (let sent = 0; sent < 60; sent += 1) await send(http, SEARCH, asText);
    hub.on(FILE_PATH, ok);
    expect(await send(http, FILE, asText)).toBe('ok');
  });

  it('has at most four requests of a quota in flight', async () => {
    const http = client();
    const open: ((response: Response) => void)[] = [];
    const held: Reply = () => new Promise<Response>((resolve) => open.push(resolve));
    hub.on(RECORD_PATH, ...times(6, held));
    hub.on(FILE_PATH, ok);

    const answers = Promise.all(times(6, held).map(() => send(http, RECORD, asText)));
    await settle();
    expect(hub.requests).toHaveLength(4);
    expect(await send(http, FILE, asText)).toBe('ok');

    open[0]?.(new Response('first'));
    await settle();
    expect(hub.requests.filter(({ path }) => path === RECORD_PATH)).toHaveLength(5);
    for (const resolve of open) resolve(new Response('later'));
    await settle();
    for (const resolve of open) resolve(new Response('last'));
    expect(await answers).toEqual(['first', 'later', 'later', 'later', 'later', 'last']);
  });

  it('sheds a request that finds no free slot in 10 seconds, without sending it', async () => {
    const http = client();
    const holding = new AbortController();
    hub.on(RECORD_PATH, ...times(4, hang));
    const held = Promise.allSettled(
      times(4, hang).map(() => send(http, RECORD, asText, holding.signal)),
    );
    const rejection = rejectionOf(send(http, TREE, asText));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await rejection).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 10 },
    });
    holding.abort();
    await held;
    expect(hub.requests).toHaveLength(4);
  });

  it('rejects what is still queued when it is disposed, and everything after', async () => {
    const http = client();
    const holding = new AbortController();
    hub.on(RECORD_PATH, ...times(4, hang));
    const held = Promise.allSettled(
      times(4, hang).map(() => send(http, RECORD, asText, holding.signal)),
    );
    const queued = rejectionOf(send(http, TREE, asText));
    await settle();
    http.dispose();
    expect(await queued).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(await rejectionOf(send(http, FILE, asText))).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    holding.abort();
    await held;
  });
});

describe('requests that carry HF_TOKEN', () => {
  const BEARER = `Bearer ${FAKE_TOKEN}`;
  const acceptToken = () => hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
  /** Each request so far, as its path and whether it carried the token. */
  const trail = () =>
    hub.requests.map(({ authorization, path }) => [path, authorization === BEARER]);

  const publicModel = { id: 'example-org/public', private: false };

  it('checks the token first, then sends it', async () => {
    acceptToken();
    hub.on(SEARCH_PATH, Response.json([publicModel]));
    const { repos } = await send(client(FAKE_TOKEN), SEARCH, asPage);
    expect(repos).toEqual([publicModel]);
    expect(trail()).toEqual([
      [WHOAMI, true],
      [SEARCH_PATH, true],
    ]);
  });

  it('neither checks nor sends it when the reader does not list the repositories', async () => {
    const http = client(FAKE_TOKEN);
    hub.on(SEARCH_PATH, Response.json([publicModel]));
    hub.on(FILE_PATH, ok);
    await send(http, SEARCH, asText);
    await send(http, FILE, asText);
    expect(trail()).toEqual([
      [SEARCH_PATH, false],
      [FILE_PATH, false],
    ]);
  });

  describe('an answer that shows private access', () => {
    const next = (cursor: string) => ({
      headers: { link: `<https://huggingface.co/api/models?cursor=${cursor}>; rel="next"` },
    });
    const page = (repos: object[], cursor: string) => Response.json(repos, next(cursor));

    it.each([
      ['a private repository', page([{ id: 'example-user/secret', private: true }], 'T')],
      ['a repository without the flag', page([{ id: 'example-user/secret' }], 'T')],
      ['a flag that is null', page([{ id: 'example-user/secret', private: null }], 'T')],
      [
        'a private repository after public ones',
        page([publicModel, publicModel, { id: 'example-user/secret', private: true }], 'T'),
      ],
      ['a 401', respond(401)],
      ['a 403', respond(403)],
      ['a 401 GatedRepo', respond(401, { 'x-error-code': 'GatedRepo' })],
    ])('is replaced by the keyless one: %s', async (_case, withToken) => {
      acceptToken();
      hub.on(SEARCH_PATH, withToken, page([publicModel], 'K'));
      const answer = await send(client(FAKE_TOKEN), SEARCH, asPage);
      expect(answer).toEqual({ link: next('K').headers.link, repos: [publicModel] });
      expect(trail()).toEqual([
        [WHOAMI, true],
        [SEARCH_PATH, true],
        [SEARCH_PATH, false],
      ]);
      const [, first, second] = hub.requests;
      expect(second?.url).toBe(first?.url);
    });

    it('is replaced by the keyless error when the Hub refuses that too', async () => {
      acceptToken();
      hub.on(RECORD_PATH, respond(401), respond(401));
      const error = await failureOf(
        send(client(FAKE_TOKEN), RECORD, { read: () => [], repositories: () => [] }),
      );
      expect(error.data).toEqual({ reason: 'repo_not_found' });
      expect(trail()).toEqual([
        [WHOAMI, true],
        [RECORD_PATH, true],
        [RECORD_PATH, false],
      ]);
    });

    it('is replaced on the keyless quota, which a 429 on the repeat closes', async () => {
      const http = client(FAKE_TOKEN);
      acceptToken();
      hub.on(SEARCH_PATH, respond(401), respond(429, { ratelimit: '"api";r=0;t=118' }));
      const spent = { data: { reason: 'rate_limited', retryAfter: 118 } };
      expect(await rejectionOf(send(http, SEARCH, asPage))).toMatchObject(spent);
      // Nothing is scripted for the tree, so sending the request would fail the test.
      expect(await rejectionOf(send(http, TREE, asText))).toMatchObject(spent);
    });

    it('ends the use of the token for the requests that follow', async () => {
      const http = client(FAKE_TOKEN);
      acceptToken();
      hub.on(SEARCH_PATH, respond(401), ...times(2, Response.json([publicModel])));
      await send(http, SEARCH, asPage);
      await send(http, SEARCH, asPage);
      expect(trail().slice(2)).toEqual([
        [SEARCH_PATH, false],
        [SEARCH_PATH, false],
      ]);
    });
  });

  it('keeps its own error for any other failure', async () => {
    acceptToken();
    hub.on(RECORD_PATH, respond(404, { 'x-error-code': 'RepoNotFound' }));
    const error = await failureOf(
      send(client(FAKE_TOKEN), RECORD, { read: () => [], repositories: () => [] }),
    );
    expect(error.data).toEqual({ reason: 'repo_not_found' });
    expect(trail()).toHaveLength(2);
  });

  it('draws on another quota than the requests without it', async () => {
    const http = client(FAKE_TOKEN);
    acceptToken();
    hub.on(SEARCH_PATH, respond(429, { ratelimit: '"api";r=0;t=200' }));
    const error = await rejectionOf(send(http, SEARCH, asPage));
    expect(error).toMatchObject({ data: { reason: 'rate_limited', retryAfter: 200 } });
    hub.on(TREE_PATH, ok);
    expect(await send(http, TREE, asText)).toBe('ok');
  });

  it('keeps being sent after a 429 on a quota that is not the one it draws on', async () => {
    const http = client(FAKE_TOKEN);
    acceptToken();
    hub.on(
      SEARCH_PATH,
      respond(429, { ratelimit: '"search";r=0;t=200' }),
      Response.json([publicModel]),
    );
    expect(await rejectionOf(send(http, SEARCH, asPage))).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 200 },
    });
    expect((await send(http, SEARCH, asPage)).repos).toEqual([publicModel]);
    expect(trail().at(-1)).toEqual([SEARCH_PATH, true]);
  });

  it('holds back no keyless request when the check itself is answered with a 429', async () => {
    hub.on(WHOAMI, respond(429, { ratelimit: '"api";r=0;t=200' }));
    hub.on(SEARCH_PATH, Response.json([publicModel]));
    await send(client(FAKE_TOKEN), SEARCH, asPage);
    expect(trail()).toEqual([
      [WHOAMI, true],
      [SEARCH_PATH, false],
    ]);
  });

  it('goes out without the token when the check has no answer after 15 seconds', async () => {
    hub.on(WHOAMI, hang);
    hub.on(SEARCH_PATH, Response.json([publicModel]));
    const answer = send(client(FAKE_TOKEN), SEARCH, asPage);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(trail()).toEqual([[WHOAMI, true]]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await answer).repos).toEqual([publicModel]);
    expect(trail()).toEqual([
      [WHOAMI, true],
      [SEARCH_PATH, false],
    ]);
  });

  it('never shows the token in an error or a log record', async () => {
    const records: unknown[] = [];
    for (const level of [
      'debug',
      'info',
      'notice',
      'warning',
      'error',
      'crit',
      'alert',
      'emerg',
    ] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        records.push(args);
      });
    }
    const ctx = createMockContext();
    const seen: unknown[] = [];
    /** Runs one search on a fresh client whose check and search answer as given. */
    const run = async (check: Reply, ...answers: Reply[]) => {
      hub.on(WHOAMI, check);
      hub.on(SEARCH_PATH, ...answers);
      const outcome = client(FAKE_TOKEN)
        .request(SEARCH, asPage, ctx)
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(30_000);
      seen.push(await outcome);
    };
    const accepted = Response.json(UNPRIVILEGED_IDENTITY);
    const empty = Response.json([]);

    await run(accepted, empty);
    await run(accepted, respond(500), respond(500));
    await run(accepted, unreachable, unreachable);
    await run(accepted, hang, hang);
    await run(accepted, respond(429, { 'retry-after': '60' }));
    await run(accepted, respond(401), respond(401));
    await run(accepted, Response.json([{ id: 'a/b', private: true }]), empty);
    await run(accepted, new Response('not JSON'), new Response('not JSON'));
    await run(respond(401), empty);
    await run(respond(500), empty);
    await run(unreachable, empty);
    await run(Response.json({ auth: { accessToken: { role: 'write' } } }), empty);

    // Without records to look through, the search below would pass for the wrong reason.
    expect(records.length).toBeGreaterThan(20);
    expect(seen.filter((outcome) => outcome instanceof McpError)).toHaveLength(6);
    const everything = inspect([records, seen, ctx.log], {
      depth: Number.POSITIVE_INFINITY,
      maxArrayLength: null,
      maxStringLength: null,
      showHidden: true,
    });
    expect(everything).toContain('model search');
    expect(everything).not.toContain(FAKE_TOKEN);
  });
});

describe('the dataset viewer, a second host', () => {
  const SIZE: HubRequest = {
    operation: 'dataset size',
    quota: 'viewer',
    segments: ['size'],
    query: [['dataset', 'example-org/example-data']],
  };
  const SIZE_URL = 'https://datasets-server.huggingface.co/size';

  it('is asked at its own address, for JSON, by this server', async () => {
    hub.on(SIZE_URL, ok);
    expect(await send(client(), SIZE, asText)).toBe('ok');
    const [request] = hub.requests;
    expect(request?.url).toBe(`${SIZE_URL}?dataset=example-org%2Fexample-data`);
    expect(request?.headers.get('accept')).toBe('application/json');
    expect(request?.headers.get('user-agent')).toMatch(/^huggingface-hub-mcp-server\/1\.2\.3 /);
  });

  it('never gets HF_TOKEN, not even one that is accepted and in use, for a reader that asks for it', async () => {
    const http = client(FAKE_TOKEN);
    hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
    hub.on(SEARCH_PATH, Response.json([]));
    await send(http, SEARCH, asPage);
    // Twice, since a retry chooses its credentials again.
    hub.on(SIZE_URL, new Response('', { status: 502 }), Response.json([]));
    const answer = send(http, SIZE, asPage);
    await vi.advanceTimersByTimeAsync(1_000);
    await answer;
    expect(
      hub.requests.map(({ authorization, url }) => [new URL(url).host, authorization]),
    ).toEqual([
      ['huggingface.co', `Bearer ${FAKE_TOKEN}`],
      ['huggingface.co', `Bearer ${FAKE_TOKEN}`],
      ['datasets-server.huggingface.co', undefined],
      ['datasets-server.huggingface.co', undefined],
    ]);
  });

  it('does not even have the token checked', async () => {
    hub.on(SIZE_URL, Response.json([]));
    await send(client(FAKE_TOKEN), SIZE, asPage);
    expect(hub.requests.map(({ authorization, path }) => [path, authorization])).toEqual([
      ['/size', undefined],
    ]);
  });

  it('is followed on its own host, and not to the Hub or anywhere else', async () => {
    hub.on(SIZE_URL, redirectTo('/size-moved'));
    hub.on('https://datasets-server.huggingface.co/size-moved', ok);
    expect(await send(client(), SIZE, asText)).toBe('ok');
    for (const location of ['https://huggingface.co/size', 'https://elsewhere.example/size']) {
      hub.on(SIZE_URL, redirectTo(location));
      const error = await failureOf(send(client(), SIZE, asText));
      expect(error.data).toEqual({ retryable: false });
    }
    expect(new Set(hub.requests.map(({ url }) => new URL(url).host))).toEqual(
      new Set(['datasets-server.huggingface.co']),
    );
  });

  it.each([
    ['the viewer', SIZE, SIZE_URL, RECORD, RECORD_PATH],
    ['the Hub', RECORD, RECORD_PATH, SIZE, SIZE_URL],
  ])('leaves the other host open after a 429 of %s', async (_case, refused, at, other, otherAt) => {
    const http = client();
    hub.on(at, new Response('', { status: 429, headers: { ratelimit: '"api";r=0;t=200' } }));
    const error = await failureOf(send(http, refused, asText));
    expect(error.data).toEqual({ reason: 'rate_limited', retryAfter: 200 });
    hub.on(otherAt, ok);
    expect(await send(http, other, asText)).toBe('ok');
    // The gate of the host that refused is closed, so nothing more is sent there.
    const held = await failureOf(send(http, refused, asText));
    expect(held.data).toMatchObject({ reason: 'rate_limited' });
    expect(hub.requests).toHaveLength(2);
  });

  it('is paced apart from the Hub, 60 requests in 30 seconds', async () => {
    const http = client();
    hub.on(SIZE_URL, ...times(60, ok));
    for (let sent = 0; sent < 60; sent += 1) await send(http, SIZE, asText);
    const error = await failureOf(send(http, SIZE, asText));
    expect(error.data).toEqual({ reason: 'rate_limited', retryAfter: 30 });
    hub.on(RECORD_PATH, ok);
    expect(await send(http, RECORD, asText)).toBe('ok');
  });

  it.each(Object.entries(viewer.refused))(
    'is told apart by its own code when it refuses: %s',
    async (_case, { body, headers, status }) => {
      hub.on(SIZE_URL, Response.json(body, { headers, status }));
      const error = await failureOf(send(client(), SIZE, asText));
      expect(error.data).toEqual({
        reason: 'viewer_refused',
        retryable: false,
        viewerCode: headers['x-error-code'],
      });
      // One request: a second attempt would get the same answer.
      expect(hub.requests).toHaveLength(1);
      expect(error.message).not.toContain(body.error);
    },
  );

  it.each([
    ['its check with the Hub failed', 500, 'AuthCheckHubRequestError'],
    ['it failed in an unforeseen way', 500, 'UnexpectedApiError'],
    ['it gives no code', 503, undefined],
  ])('is asked again when %s', async (_case, status, code) => {
    const headers = code === undefined ? {} : { 'x-error-code': code };
    hub.on(SIZE_URL, new Response('', { status, headers }), ok);
    const answer = send(client(), SIZE, asText);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answer).toBe('ok');
  });

  it('writes none of its refusals to the error log', async () => {
    const logged = vi.spyOn(logger, 'error');
    const { body, headers, status } = viewer.refused.fileSystem;
    hub.on(SIZE_URL, Response.json(body, { headers, status }));
    await failureOf(send(client(), SIZE, asText));
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  describe('isolated viewer-query lane (/search and /filter)', () => {
    const FILTER: HubRequest = {
      operation: 'dataset row filter',
      quota: 'viewer-query',
      segments: ['filter'],
      query: [
        ['dataset', 'example-org/example-data'],
        ['config', 'default'],
        ['split', 'train'],
        ['where', '"category"=\'closed_qa\''],
      ],
    };
    const FILTER_URL = 'https://datasets-server.huggingface.co/filter';

    it('uses datasets-server without HF_TOKEN and never checks the token', async () => {
      hub.on(FILTER_URL, Response.json([]));
      await send(client(FAKE_TOKEN), FILTER, asPage);
      expect(hub.requests).toHaveLength(1);
      expect(hub.requests[0]?.url).toContain(FILTER_URL);
      expect(hub.requests[0]?.authorization).toBeUndefined();
      expect(hub.requests[0]?.headers.get('accept')).toBe('application/json');
    });

    it('runs one bounded 25-second attempt with no timeout retry', async () => {
      hub.on(FILTER_URL, hang);
      const rejection = rejectionOf(send(client(), FILTER, asText));
      await vi.advanceTimersByTimeAsync(24_999);
      expect(hub.requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const error = await rejection;
      expect(error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
      expect((error as McpError).message).toContain('25 seconds');
      expect(hub.requests).toHaveLength(1);
    });

    it('does not retry a 503 without code or a network error', async () => {
      hub.on(FILTER_URL, respond(503));
      const statusError = await failureOf(send(client(), FILTER, asText));
      expect(statusError.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(hub.requests).toHaveLength(1);

      hub.on(FILTER_URL, unreachable);
      const netError = await failureOf(send(client(), FILTER, asText));
      expect(netError.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(hub.requests).toHaveLength(2);
    });

    it('maps 422 InvalidParameter and 503 ResponseNotReady to viewer_refused in one request', async () => {
      for (const entry of [
        viewer.refused.invalidWhereSyntax,
        viewer.refused.invalidWhereColumn,
        viewer.refused.indexLoading,
      ]) {
        hub.on(
          FILTER_URL,
          Response.json(entry.body, { headers: entry.headers, status: entry.status }),
        );
        const error = await failureOf(send(client(), FILTER, asText));
        expect(error.data).toEqual({
          reason: 'viewer_refused',
          retryable: false,
          viewerCode: entry.headers['x-error-code'],
        });
      }
      expect(hub.requests).toHaveLength(3);
    });

    it('caps concurrency at 2 without starving dataset-viewer (/size, /info, /rows)', async () => {
      const http = client();
      const holding = new AbortController();
      hub.on(FILTER_URL, hang, hang);
      const held = Promise.allSettled([
        send(http, FILTER, asText, holding.signal),
        send(http, FILTER, asText, holding.signal),
      ]);
      const third = rejectionOf(send(http, FILTER, asText));
      await settle();
      expect(hub.requests).toHaveLength(2);

      // Plain viewer reads stay completely unblocked while both query slots are saturated.
      hub.on(SIZE_URL, ok);
      expect(await send(http, SIZE, asText)).toBe('ok');

      await vi.advanceTimersByTimeAsync(10_000);
      expect(await third).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'rate_limited', retryAfter: 10 },
      });
      holding.abort();
      await held;
      expect(hub.requests).toHaveLength(3);
    });

    it('isolates 429 cooldowns between viewer-query, viewer, and api', async () => {
      const http = client();
      hub.on(FILTER_URL, respond(429, { 'retry-after': '120' }));
      expect(await failureOf(send(http, FILTER, asText))).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'rate_limited', retryAfter: 120 },
      });

      // viewer-query gate is closed, while viewer and api stay open.
      expect(await rejectionOf(send(http, FILTER, asText))).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'rate_limited' },
      });
      hub.on(SIZE_URL, ok);
      hub.on(RECORD_PATH, ok);
      expect(await send(http, SIZE, asText)).toBe('ok');
      expect(await send(http, RECORD, asText)).toBe('ok');
      expect(hub.requests).toHaveLength(3);
    });

    it('leaves viewer-query open when dataset-viewer receives a 429', async () => {
      const http = client();
      hub.on(SIZE_URL, respond(429, { 'retry-after': '120' }));
      await failureOf(send(http, SIZE, asText));
      hub.on(FILTER_URL, ok);
      expect(await send(http, FILTER, asText)).toBe('ok');
    });

    it('propagates caller cancellation immediately', async () => {
      const caller = new AbortController();
      hub.on(FILTER_URL, hang);
      const rejection = rejectionOf(send(client(), FILTER, asText, caller.signal));
      await settle();
      caller.abort(new Error('caller cancelled'));
      expect(await rejection).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      expect(hub.requests).toHaveLength(1);
    });
  });
});

describe('storage redirects on file reads', () => {
  const COMMIT = 'f2c8dc763ffb71835f6d1a05b76cd4e67351c2a9';
  const SHA256 = 'd1e264882b17618db4f4a00b6f87f48134222bc5c15eefb3d46aae9519e89d11';
  const RESOLVE_PATH = `/datasets/example-org/economic-data/resolve/${COMMIT}/data.csv`;
  const RESOLVE: HubRequest = {
    allowStorageRedirect: true,
    operation: 'file read',
    quota: 'files',
    segments: ['datasets', 'example-org', 'economic-data', 'resolve', COMMIT, 'data.csv'],
    target: {
      path: 'data.csv',
      repo: { type: 'dataset', id: 'example-org/economic-data' },
      revision: COMMIT,
    },
  };
  const STORAGE_BASE =
    'https://us.aws.cdn.hf.co/xet-bridge-us/67a404bc8c6d42c5ec097433/3864be6a21188144ffa99049e1c86192f31c7cd524c879c739988fca9c297d4a';
  const SIGNED_URL = `${STORAGE_BASE}?response-content-type=text%2Fcsv%3B+charset%3Dutf-8&Expires=1798868013&Signature=fake`;

  const storageRedirect = (
    location = SIGNED_URL,
    extraHeaders: Record<string, string> = {},
  ): Response =>
    respond(
      302,
      {
        location,
        'x-repo-commit': COMMIT,
        'x-linked-size': '197',
        'x-linked-etag': `"${SHA256}"`,
        ...extraHeaders,
      },
      `Found. Redirecting to ${location}`,
    );

  const storageOk = (body = 'interaction_type,pct\ndirective,22.5\n'): Response =>
    new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/csv; charset=utf-8', 'x-hf-cdn-pop': 'aws-us-west-2' },
    });

  it.each([
    ['us.aws.cdn.hf.co', SIGNED_URL, STORAGE_BASE],
    [
      'cas-bridge.xethub.hf.co',
      'https://cas-bridge.xethub.hf.co/blob/abc?sig=1',
      'https://cas-bridge.xethub.hf.co/blob/abc',
    ],
    ['cdn-lfs.hf.co', 'https://cdn-lfs.hf.co/repos/abc', 'https://cdn-lfs.hf.co/repos/abc'],
    [
      'explicit default port 443',
      'https://us.aws.cdn.hf.co:443/xet-bridge-us/blob',
      'https://us.aws.cdn.hf.co/xet-bridge-us/blob',
    ],
  ])(
    'follows a redirect to %s on opted-in file reads and preserves hubCommit',
    async (_case, location, matchUrl) => {
      hub.on(RESOLVE_PATH, storageRedirect(location));
      hub.on(matchUrl, storageOk());
      const seen = await send(client(), RESOLVE, {
        read: ({ body, hubCommit, url }) => ({
          body: new TextDecoder().decode(body),
          hubCommit,
          host: url.host,
        }),
      });
      expect(seen).toEqual({
        body: 'interaction_type,pct\ndirective,22.5\n',
        hubCommit: COMMIT,
        host: new URL(matchUrl).host,
      });
      expect(hub.requests).toHaveLength(2);
    },
  );

  it('keeps x-repo-commit and hubUrl from the last huggingface.co hop through a same-origin redirect', async () => {
    const renamedHop = '/datasets/new-org/economic-data/resolve/main/data.csv';
    hub.on(RESOLVE_PATH, respond(307, { location: renamedHop, 'x-repo-commit': 'older-commit' }));
    hub.on(renamedHop, storageRedirect(SIGNED_URL, { 'x-repo-commit': COMMIT }));
    hub.on(STORAGE_BASE, storageOk('ok'));
    const seen = await send(client(), RESOLVE, {
      read: (answer) => ({ hubCommit: answer.hubCommit, hubUrl: answer.hubUrl?.pathname }),
    });
    expect(seen).toEqual({ hubCommit: COMMIT, hubUrl: renamedHop });
    expect(hub.requests).toHaveLength(3);
  });

  it('refuses https://*.hf.co redirects when allowStorageRedirect is not set', async () => {
    hub.on(FILE_PATH, storageRedirect());
    const error = await failureOf(send(client(), FILE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests).toHaveLength(1);
  });

  it('refuses https://*.hf.co redirects on API requests even if allowStorageRedirect is set', async () => {
    hub.on(RECORD_PATH, storageRedirect());
    const error = await failureOf(
      send(client(), { ...RECORD, allowStorageRedirect: true }, asText),
    );
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests).toHaveLength(1);
  });

  it.each([
    ['bare apex hf.co', 'https://hf.co/xet-bridge-us/blob'],
    ['leading dot .hf.co', 'https://.hf.co/xet-bridge-us/blob'],
    ['empty label a..hf.co', 'https://a..hf.co/xet-bridge-us/blob'],
    ['suffix lookalike evilhf.co', 'https://evilhf.co/xet-bridge-us/blob'],
    ['host prefix attack', 'https://us.aws.cdn.hf.co.evil.example/blob'],
    ['trailing dot', 'https://us.aws.cdn.hf.co./blob'],
    ['plain HTTP', 'http://us.aws.cdn.hf.co/blob'],
    ['non-default port', 'https://us.aws.cdn.hf.co:8443/blob'],
    ['username userinfo', 'https://user@us.aws.cdn.hf.co/blob'],
    ['username and password userinfo', 'https://user:pass@us.aws.cdn.hf.co/blob'],
    ['password-only userinfo', 'https://:pass@us.aws.cdn.hf.co/blob'],
    ['subdomain of huggingface.co', 'https://cdn.huggingface.co/blob'],
    ['unrelated host', 'https://elsewhere.example/blob'],
  ])('refuses storage redirect to %s without sending a request there', async (_case, location) => {
    hub.on(RESOLVE_PATH, storageRedirect(location));
    const error = await failureOf(send(client(), RESOLVE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests.map(({ url }) => url)).toEqual([`https://huggingface.co${RESOLVE_PATH}`]);
  });

  it.each([
    ['absolute URL', 'https://huggingface.co/api/models'],
    ['protocol-relative URL', '//huggingface.co/api/models'],
  ])('refuses bouncing back from storage to huggingface.co (%s)', async (_case, location) => {
    hub.on(RESOLVE_PATH, storageRedirect());
    hub.on(STORAGE_BASE, respond(302, { location }));
    const error = await failureOf(send(client(), RESOLVE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests).toHaveLength(2);
  });

  it('allows storage-to-storage redirects up to five total hops and rejects a sixth', async () => {
    const secondStorage = 'https://eu.aws.cdn.hf.co/xet-bridge-eu/blob';
    hub.on(RESOLVE_PATH, storageRedirect());
    hub.on(STORAGE_BASE, respond(302, { location: secondStorage }));
    hub.on(secondStorage, storageOk('from-eu'));
    expect(await send(client(), RESOLVE, asText)).toBe('from-eu');
    expect(hub.requests).toHaveLength(3);

    hub.on(RESOLVE_PATH, storageRedirect());
    hub.on(STORAGE_BASE, ...times(5, respond(302, { location: SIGNED_URL })));
    const error = await failureOf(send(client(), RESOLVE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests).toHaveLength(9);
  });

  it('never checks or sends HF_TOKEN on a storage-redirected file read', async () => {
    const http = client(FAKE_TOKEN);
    hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
    hub.on(SEARCH_PATH, Response.json([]));
    await send(http, SEARCH, asPage);

    hub.on(RESOLVE_PATH, storageRedirect());
    hub.on(STORAGE_BASE, storageOk('csv'));
    expect(await send(http, RESOLVE, asText)).toBe('csv');
    expect(
      hub.requests.slice(2).map(({ authorization, url }) => [new URL(url).host, authorization]),
    ).toEqual([
      ['huggingface.co', undefined],
      ['us.aws.cdn.hf.co', undefined],
    ]);
  });

  it('refuses a storage redirect if a reader would carry HF_TOKEN', async () => {
    const http = client(FAKE_TOKEN);
    hub.on(WHOAMI, Response.json(UNPRIVILEGED_IDENTITY));
    hub.on(RESOLVE_PATH, storageRedirect());
    const error = await failureOf(send(http, RESOLVE, { read: () => [], repositories: () => [] }));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(hub.requests.map(({ url }) => new URL(url).host)).toEqual([
      'huggingface.co',
      'huggingface.co',
    ]);
  });

  it('stops before fetching storage when x-linked-size exceeds 16 MiB', async () => {
    hub.on(
      RESOLVE_PATH,
      storageRedirect(SIGNED_URL, {
        'x-linked-size': String(16 * MIB + 1),
        'x-linked-etag': `"${SHA256}"`,
      }),
    );
    const answer = await send(client(), RESOLVE, { read: (a) => a });
    expect(answer.tooLarge).toEqual({ sizeBytes: 16 * MIB + 1, sha256: SHA256 });
    expect(answer.hubCommit).toBe(COMMIT);
    expect(hub.requests).toHaveLength(1);
  });

  it('follows storage when x-linked-size is exactly 16 MiB and enforces the 16 MiB stream cap', async () => {
    hub.on(RESOLVE_PATH, storageRedirect(SIGNED_URL, { 'x-linked-size': String(16 * MIB) }));
    hub.on(STORAGE_BASE, storageOk('small-exact'));
    expect(await send(client(), RESOLVE, asText)).toBe('small-exact');

    const cancelled = vi.fn();
    hub.on(RESOLVE_PATH, storageRedirect(SIGNED_URL, { 'x-linked-size': '100' }));
    hub.on(
      STORAGE_BASE,
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(MIB));
            },
            cancel: cancelled,
          }),
        ),
    );
    const error = await failureOf(send(client(), RESOLVE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false });
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(hub.requests).toHaveLength(4);
  });

  it.each<[string, Response]>([
    ['400', respond(400)],
    ['401 without code', respond(401)],
    ['401 RepoNotFound', respond(401, { 'x-error-code': 'RepoNotFound' })],
    ['401 GatedRepo', respond(401, { 'x-error-code': 'GatedRepo' })],
    ['403', respond(403)],
    ['403 GatedRepo', respond(403, { 'x-error-code': 'GatedRepo' })],
    ['403 disabled', respond(403, { 'x-error-message': 'Access to this resource is disabled.' })],
    ['404 without code', respond(404)],
    ['404 EntryNotFound', respond(404, { 'x-error-code': 'EntryNotFound' })],
    ['404 RevisionNotFound', respond(404, { 'x-error-code': 'RevisionNotFound' })],
    ['501', respond(501)],
  ])(
    'maps non-transient storage %s to non-retryable ServiceUnavailable without retrying',
    async (_case, reply) => {
      hub.on(RESOLVE_PATH, storageRedirect());
      hub.on(STORAGE_BASE, reply);
      const error = await failureOf(send(client(), RESOLVE, asText));
      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data).toEqual({ retryable: false });
      expect(error.data?.reason).toBeUndefined();
      expect(hub.requests).toHaveLength(2);
    },
  );

  it.each<[string, () => Reply]>([
    ['408', () => respond(408)],
    ['429 without headers', () => respond(429)],
    ['429 with RateLimit resolvers', () => respond(429, { ratelimit: '"resolvers";r=0;t=118' })],
    ['429 with Retry-After', () => respond(429, { 'retry-after': '60' })],
    ['500', () => respond(500)],
    ['502', () => respond(502)],
    ['503', () => respond(503)],
    ['504', () => respond(504)],
    ['network error', () => unreachable],
  ])(
    'retries transient storage %s once via a fresh /resolve/ and fails as ServiceUnavailable',
    async (_case, reply) => {
      hub.on(RESOLVE_PATH, storageRedirect(), storageRedirect());
      hub.on(STORAGE_BASE, reply(), reply());
      const error = await failureOf(send(client(), RESOLVE, asText));
      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBeUndefined();
      expect(hub.requests).toHaveLength(4);
      expect(hub.requests.map(({ url }) => new URL(url).host)).toEqual([
        'huggingface.co',
        'us.aws.cdn.hf.co',
        'huggingface.co',
        'us.aws.cdn.hf.co',
      ]);
    },
  );

  it.each<[string, Reply]>([
    ['storage 429', respond(429, { ratelimit: '"resolvers";r=0;t=118' })],
    ['storage 503', respond(503)],
    ['storage attempt timeout', hang],
    ['storage mid-stream stall', stall],
    ['storage network error', unreachable],
  ])('recovers on retry via a fresh /resolve/ signed URL after %s', async (_case, firstFailure) => {
    const freshStorage = 'https://us.aws.cdn.hf.co/xet-bridge-us/fresh-blob';
    hub.on(RESOLVE_PATH, storageRedirect(SIGNED_URL), storageRedirect(freshStorage));
    hub.on(STORAGE_BASE, firstFailure);
    hub.on(freshStorage, storageOk('recovered'));
    const answer = send(client(), RESOLVE, asText);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await answer).toBe('recovered');
    expect(hub.requests.map(({ url }) => url)).toEqual([
      `https://huggingface.co${RESOLVE_PATH}`,
      SIGNED_URL,
      `https://huggingface.co${RESOLVE_PATH}`,
      freshStorage,
    ]);
  });

  it('maps a storage timeout on the final attempt to ServiceUnavailable', async () => {
    hub.on(RESOLVE_PATH, storageRedirect(), storageRedirect());
    hub.on(STORAGE_BASE, respond(503), hang);
    const error = await failureOf(send(client(), RESOLVE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBeUndefined();
    expect(hub.requests).toHaveLength(4);
  });

  it('does not close the hub-files pacer cooldown on a storage 429', async () => {
    const http = client();
    hub.on(RESOLVE_PATH, storageRedirect(), storageRedirect());
    hub.on(
      STORAGE_BASE,
      respond(429, { ratelimit: '"resolvers";r=0;t=118', 'retry-after': '118' }),
      respond(429, { ratelimit: '"resolvers";r=0;t=118', 'retry-after': '118' }),
    );
    const error = await failureOf(send(http, RESOLVE, asText));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBeUndefined();

    // hub-files pacer must still be open immediately after storage 429.
    hub.on(FILE_PATH, ok);
    expect(await send(http, FILE, asText)).toBe('ok');
  });

  it('still closes the hub-files pacer on a Hub /resolve/ 429', async () => {
    const http = client();
    hub.on(RESOLVE_PATH, respond(429, { ratelimit: '"resolvers";r=0;t=118' }));
    const first = rejectionOf(send(http, RESOLVE, asText));
    await settle();
    expect(await first).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 118 },
    });
    // Nothing scripted for FILE_PATH: if the pacer were open, sending it would fail the test.
    expect(await rejectionOf(send(http, FILE, asText))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 118 },
    });
  });

  it('propagates caller cancellation during a storage fetch without retrying', async () => {
    const caller = new AbortController();
    hub.on(RESOLVE_PATH, storageRedirect());
    hub.on(STORAGE_BASE, hang);
    const rejection = rejectionOf(send(client(), RESOLVE, asText, caller.signal));
    await settle();
    caller.abort(new Error('caller cancelled'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await rejection).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(hub.requests).toHaveLength(2);
  });
});
