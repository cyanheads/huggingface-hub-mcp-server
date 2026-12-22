/**
 * @fileoverview Tests for the decision to send `HF_TOKEN`, observed on the requests that leave the process: the one identity that is accepted, every one that is refused, checks that get no answer, how long each outcome holds, and what reaches the process log. Expected values come from the `HF_TOKEN` section of docs/design.md.
 * @module tests/services/huggingface-hub/hub-token.test
 */

import { inspect } from 'node:util';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  type AnswerReader,
  HubHttp,
  type HubRequest,
  readJson,
} from '@/services/huggingface-hub/http.js';
import { type HubModel, ModelSchema } from '@/services/huggingface-hub/schemas.js';
import {
  FAKE_TOKEN,
  hang,
  type Reply,
  scriptHub,
  UNPRIVILEGED_IDENTITY,
  unreachable,
} from '../../helpers/hub-fetch.js';

const hub = scriptHub();

const WHOAMI = '/api/whoami-v2';
const SEARCH_PATH = '/api/models';
const RECORD_PATH = '/api/models/example-org/example-model';
const MINUTE_MS = 60_000;
/** How long every outcome of a check holds. */
const CHECK_HOLDS_MS = 10 * MINUTE_MS;

const SEARCH: HubRequest = { operation: 'model search', quota: 'api', segments: ['api', 'models'] };

const RECORD: HubRequest = {
  operation: 'model record',
  quota: 'api',
  segments: ['api', 'models', 'example-org', 'example-model'],
  target: { repo: { type: 'model', id: 'example-org/example-model' } },
};

const asModels: AnswerReader<HubModel[]> = {
  read: (answer) => readJson(answer, ModelSchema.array(), 'model search'),
  repositories: (repos) => repos,
};

const asModel: AnswerReader<HubModel> = {
  read: (answer) => readJson(answer, ModelSchema, 'model record'),
  repositories: (repo) => [repo],
};

const accepted = Response.json(UNPRIVILEGED_IDENTITY);
const publicPage = Response.json([{ id: 'example-org/public', private: false }]);

/** `whoami-v2` for the accepted token, with some of what it says about access replaced. */
const identity = (accessToken: object): object => ({
  ...UNPRIVILEGED_IDENTITY,
  auth: {
    ...UNPRIVILEGED_IDENTITY.auth,
    accessToken: { ...UNPRIVILEGED_IDENTITY.auth.accessToken, ...accessToken },
  },
});

const fineGrained = (permissions: object): object =>
  identity({
    fineGrained: { ...UNPRIVILEGED_IDENTITY.auth.accessToken.fineGrained, ...permissions },
  });

const client = (token: string | undefined = FAKE_TOKEN) => new HubHttp({ token, version: '1.2.3' });

/** Sends one search and says which token it carried. */
async function tokenOnSearch(http: HubHttp, ctx = createMockContext()): Promise<string | null> {
  hub.on(SEARCH_PATH, publicPage);
  await http.request(SEARCH, asModels, ctx);
  return hub.requests.at(-1)?.authorization?.replace('Bearer ', '') ?? null;
}

const checksSent = () => hub.requests.filter(({ path }) => path === WHOAMI).length;

let warning: MockInstance<typeof logger.warning>;
const warnings = () => warning.mock.calls.map(([message]) => message);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z') });
  warning = vi.spyOn(logger, 'warning').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('without a token', () => {
  it('asks nothing and warns about nothing', async () => {
    const http = new HubHttp({ token: undefined, version: '1.2.3' });
    expect(await tokenOnSearch(http)).toBeNull();
    expect(checksSent()).toBe(0);
    expect(warnings()).toEqual([]);
  });
});

describe('an accepted token', () => {
  it.each([
    ['one created with no permissions', UNPRIVILEGED_IDENTITY],
    [
      'one whose answer leaves out the account-wide fields',
      identity({ fineGrained: { scoped: [] } }),
    ],
    ['one that says it cannot read gated repositories', fineGrained({ canReadGatedRepos: false })],
    ['one with an empty list of global permissions', fineGrained({ global: [] })],
  ])('is %s', async (_case, whoami) => {
    hub.on(WHOAMI, Response.json(whoami));
    expect(await tokenOnSearch(client())).toBe(FAKE_TOKEN);
    expect(hub.requests[0]).toMatchObject({
      authorization: `Bearer ${FAKE_TOKEN}`,
      url: 'https://huggingface.co/api/whoami-v2',
    });
    expect(warnings()).toEqual([]);
  });

  it('is checked every 10 minutes', async () => {
    const http = client();
    hub.on(WHOAMI, accepted);
    await tokenOnSearch(http);
    vi.advanceTimersByTime(CHECK_HOLDS_MS - 1);
    expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    expect(checksSent()).toBe(1);

    vi.advanceTimersByTime(1);
    hub.on(WHOAMI, accepted);
    expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    expect(checksSent()).toBe(2);
  });

  it('goes unused once a permission was added to it', async () => {
    const http = client();
    hub.on(WHOAMI, accepted);
    await tokenOnSearch(http);
    vi.advanceTimersByTime(CHECK_HOLDS_MS);
    hub.on(WHOAMI, Response.json(fineGrained({ scoped: [{ permissions: ['repo.read'] }] })));
    expect(await tokenOnSearch(http)).toBeNull();
    expect(warnings()).toHaveLength(1);
  });
});

describe('a refused token', () => {
  const repoScope = {
    entity: { _id: '000000000000000000000062', type: 'user', name: 'example-user' },
    permissions: ['repo.content.read'],
  };

  it.each<[string, unknown]>([
    ['a read token', identity({ role: 'read', fineGrained: undefined })],
    ['a write token', identity({ role: 'write', fineGrained: undefined })],
    ['a role this server does not know', identity({ role: 'admin' })],
    ['a read token that also lists no scopes', identity({ role: 'read' })],
    ['a fine-grained token with a scope', fineGrained({ scoped: [repoScope] })],
    ['a scope without permissions', fineGrained({ scoped: [{ ...repoScope, permissions: [] }] })],
    ['one that can read gated repositories', fineGrained({ canReadGatedRepos: true })],
    ['one with a global permission', fineGrained({ global: ['discussion.write'] })],
    ['a fine-grained token without details', identity({ fineGrained: undefined })],
    ['details without a list of scopes', fineGrained({ scoped: undefined })],
    ['a list of scopes that is null', fineGrained({ scoped: null })],
    ['scopes in another shape', fineGrained({ scoped: {} })],
    ['no role', identity({ role: undefined })],
    ['an answer without a token', { ...UNPRIVILEGED_IDENTITY, auth: { type: 'access_token' } }],
    ['an answer without auth', { type: 'user', name: 'example-user' }],
    ['an empty object', {}],
    ['a list', [UNPRIVILEGED_IDENTITY]],
    ['null', null],
    ['a bare string', 'fineGrained'],
  ])('is %s', async (_case, whoami) => {
    hub.on(WHOAMI, Response.json(whoami));
    expect(await tokenOnSearch(client())).toBeNull();
    expect(warnings()).toHaveLength(1);
  });

  it.each([401, 403, 404])('is one the check answers with %i', async (status) => {
    hub.on(WHOAMI, new Response('Invalid credentials', { status }));
    const http = client();
    expect(await tokenOnSearch(http)).toBeNull();
    expect(warnings()).toHaveLength(1);

    vi.advanceTimersByTime(CHECK_HOLDS_MS - 1);
    expect(await tokenOnSearch(http)).toBeNull();
    expect(checksSent()).toBe(1);
  });

  it.each([
    ['a line break', 'fake-token\r\nX-Injected: 1'],
    ['a space', 'fake token'],
    ['a NUL', `fake-token${String.fromCharCode(0)}`],
    ['a delete character', `fake-token${String.fromCharCode(0x7f)}`],
    ['a letter outside ASCII', `fake-token-${String.fromCharCode(0xe9)}`],
    ['a zero-width space', `fake-token${String.fromCharCode(0x200b)}`],
  ])('is one that holds %s, which is never sent anywhere', async (_case, token) => {
    expect(await tokenOnSearch(client(token))).toBeNull();
    expect(checksSent()).toBe(0);
    expect(warnings()).toHaveLength(1);
    expect(inspect(warning.mock.calls, { depth: 10 })).not.toContain('fake');
  });

  it('is checked again after 10 minutes, and used if it qualifies by then', async () => {
    const http = client();
    hub.on(WHOAMI, Response.json(identity({ role: 'read' })));
    await tokenOnSearch(http);
    vi.advanceTimersByTime(CHECK_HOLDS_MS - 1);
    expect(await tokenOnSearch(http)).toBeNull();
    expect(checksSent()).toBe(1);

    vi.advanceTimersByTime(1);
    hub.on(WHOAMI, accepted);
    expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
  });

  it('is warned about once, naming the variable and the kind of token to create', async () => {
    const http = client();
    hub.on(WHOAMI, ...[1, 2].map(() => Response.json(identity({ role: 'read' }))));
    await tokenOnSearch(http);
    vi.advanceTimersByTime(CHECK_HOLDS_MS);
    await tokenOnSearch(http);
    expect(checksSent()).toBe(2);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('HF_TOKEN');
    expect(warnings()[0]).toMatch(/fine-grained .*no permissions/);
  });

  it('is never mentioned to the client', async () => {
    const ctx = createMockContext();
    hub.on(WHOAMI, Response.json(identity({ role: 'read' })));
    await tokenOnSearch(client(), ctx);
    expect((ctx.log as MockContextLogger).calls).toEqual([]);
  });
});

describe('a check that gets no answer', () => {
  const failures: [string, Reply][] = [
    ['a network error', unreachable],
    ['a body that is not JSON', new Response('<!doctype html>')],
    ['a 429', new Response('slow down', { status: 429 })],
    ['a 500', new Response('broken', { status: 500 })],
    ['a 501', new Response('broken', { status: 501 })],
    ['a 503', new Response('broken', { status: 503 })],
    ['a 504', new Response('broken', { status: 504 })],
  ];

  it.each(failures)(
    'leaves the token unused for 10 minutes, without a warning: %s',
    async (_case, reply) => {
      const http = client();
      hub.on(WHOAMI, reply);
      expect(await tokenOnSearch(http)).toBeNull();
      expect(warnings()).toEqual([]);

      vi.advanceTimersByTime(CHECK_HOLDS_MS - 1);
      expect(await tokenOnSearch(http)).toBeNull();
      expect(checksSent()).toBe(1);

      vi.advanceTimersByTime(1);
      hub.on(WHOAMI, accepted);
      expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    },
  );

  it('counts those 10 minutes from the timeout of a check that hangs', async () => {
    const http = client();
    hub.on(WHOAMI, hang);
    const first = tokenOnSearch(http);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await first).toBeNull();

    vi.advanceTimersByTime(CHECK_HOLDS_MS - 1);
    expect(await tokenOnSearch(http)).toBeNull();
    expect(checksSent()).toBe(1);

    vi.advanceTimersByTime(1);
    hub.on(WHOAMI, accepted);
    expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
  });

  it('stops the use of a token that an earlier check accepted', async () => {
    const http = client();
    hub.on(WHOAMI, accepted);
    await tokenOnSearch(http);
    vi.advanceTimersByTime(CHECK_HOLDS_MS);
    hub.on(WHOAMI, unreachable);
    expect(await tokenOnSearch(http)).toBeNull();
  });
});

describe('concurrent callers', () => {
  it('share one check', async () => {
    const http = client();
    hub.on(WHOAMI, accepted);
    hub.on(SEARCH_PATH, publicPage, publicPage, publicPage);
    await Promise.all([1, 2, 3].map(() => http.request(SEARCH, asModels, createMockContext())));
    expect(hub.requests.map(({ authorization, path }) => [path, authorization])).toEqual([
      [WHOAMI, `Bearer ${FAKE_TOKEN}`],
      ...[1, 2, 3].map(() => [SEARCH_PATH, `Bearer ${FAKE_TOKEN}`]),
    ]);
  });

  it('keep waiting when the one that started the check leaves', async () => {
    const http = client();
    const leaving = new AbortController();
    const reason = new Error('the caller went away');
    let answer: (response: Response) => void = () => undefined;
    hub.on(WHOAMI, () => new Promise<Response>((resolve) => (answer = resolve)));
    hub.on(SEARCH_PATH, publicPage);

    const left = http
      .request(SEARCH, asModels, createMockContext({ signal: leaving.signal }))
      .catch((error: unknown) => error);
    const stayed = http.request(SEARCH, asModels, createMockContext());
    await vi.advanceTimersByTimeAsync(0);
    leaving.abort(reason);
    expect(await left).toBe(reason);

    answer(Response.json(UNPRIVILEGED_IDENTITY));
    await stayed;
    expect(checksSent()).toBe(1);
    expect(hub.requests.at(-1)?.authorization).toBe(`Bearer ${FAKE_TOKEN}`);
  });
});

describe('after an answer that showed private access', () => {
  const secret = Response.json([{ id: 'example-user/secret', private: true }]);

  /** A client whose accepted token was set aside `elapsedMs` after its check. */
  async function setAside(elapsedMs: number, ctx = createMockContext()): Promise<HubHttp> {
    const http = client();
    hub.on(WHOAMI, accepted);
    await tokenOnSearch(http);
    vi.advanceTimersByTime(elapsedMs);
    hub.on(SEARCH_PATH, secret, publicPage);
    await http.request(SEARCH, asModels, ctx);
    return http;
  }

  it('the token is unused until its next check, 10 minutes after the last one', async () => {
    const http = await setAside(4 * MINUTE_MS);
    vi.advanceTimersByTime(6 * MINUTE_MS - 1);
    expect(await tokenOnSearch(http)).toBeNull();
    expect(checksSent()).toBe(1);

    vi.advanceTimersByTime(1);
    hub.on(WHOAMI, accepted);
    expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
  });

  it('the process log says so, without naming a repository', async () => {
    const ctx = createMockContext();
    await setAside(0, ctx);
    expect(warnings()).toHaveLength(1);
    const record = inspect(warning.mock.calls, { depth: 10 });
    expect(record).toContain('HF_TOKEN');
    expect(record).not.toContain('example-user');
    expect((ctx.log as MockContextLogger).calls).toEqual([]);
  });

  it('two answers in flight at once are both replaced, and logged once', async () => {
    const http = client();
    hub.on(WHOAMI, accepted);
    hub.on(SEARCH_PATH, secret, secret, publicPage, publicPage);
    const pages = await Promise.all(
      [1, 2].map(() => http.request(SEARCH, asModels, createMockContext())),
    );
    expect(pages.map((repos) => repos.map(({ id }) => id))).toEqual([
      ['example-org/public'],
      ['example-org/public'],
    ]);
    expect(warnings()).toHaveLength(1);
  });

  it('a request that starts before the keyless repeat is answered goes out without the token', async () => {
    const http = client();
    const repeat = Promise.withResolvers<Response>();
    hub.on(WHOAMI, accepted);
    hub.on(SEARCH_PATH, secret, () => repeat.promise);
    const first = http.request(SEARCH, asModels, createMockContext());
    await vi.advanceTimersByTimeAsync(0);
    expect(await tokenOnSearch(http)).toBeNull();
    repeat.resolve(Response.json([]));
    await first;
  });
});

describe('after a request with the token was refused', () => {
  const publicRecord = () => Response.json({ id: 'example-org/example-model', private: false });
  const refusal = (status: number, headers: Record<string, string> = {}) =>
    new Response('the Hub says no', { status, headers });
  const disabled = refusal(403, {
    'x-error-message': 'Access to this resource is disabled.',
  });

  /** A client whose token was accepted and used once. */
  async function start(): Promise<HubHttp> {
    const http = client();
    hub.on(WHOAMI, accepted);
    expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    return http;
  }

  /** Reads the record, with the clock past every retry, and returns what came of it. */
  async function readRecord(http: HubHttp): Promise<unknown> {
    const outcome = http
      .request(RECORD, asModel, createMockContext())
      .then(({ id }) => id)
      .catch((error: unknown) => (error instanceof McpError ? error.data?.reason : error));
    await vi.advanceTimersByTimeAsync(30_000);
    return await outcome;
  }

  /** Whether each request for the record carried the token. */
  const recordTrail = () =>
    hub.requests
      .filter(({ path }) => path === RECORD_PATH)
      .map(({ authorization }) => authorization !== undefined);

  describe('for a record', () => {
    it.each<[string, Response, Response, string]>([
      ['401, then 401: a missing repository', refusal(401), refusal(401), 'repo_not_found'],
      ['403, then 403: a disabled one', disabled, disabled, 'repo_disabled'],
      ['403, then 401: a private one', refusal(403), refusal(401), 'repo_not_found'],
      [
        '401, then 404 with a code',
        refusal(401),
        refusal(404, { 'x-error-code': 'RepoNotFound' }),
        'repo_not_found',
      ],
    ])('it stays in use when the repeat fails too: %s', async (_case, first, repeat, reason) => {
      const http = await start();
      hub.on(RECORD_PATH, first, repeat);
      expect(await readRecord(http)).toBe(reason);
      expect(recordTrail()).toEqual([true, false]);
      expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
      expect(warnings()).toEqual([]);
    });

    it.each([
      ['a 401', refusal(401)],
      ['a 403', refusal(403)],
      ['a 401 GatedRepo', refusal(401, { 'x-error-code': 'GatedRepo' })],
    ])('it goes unused when the repeat succeeds after %s', async (_case, first) => {
      const http = await start();
      hub.on(RECORD_PATH, first, publicRecord());
      expect(await readRecord(http)).toBe('example-org/example-model');
      expect(recordTrail()).toEqual([true, false]);
      expect(await tokenOnSearch(http)).toBeNull();
      expect(warnings()).toHaveLength(1);
    });

    it.each<[string, Reply[], boolean[]]>([
      ['a 429', [refusal(429, { ratelimit: '"api";r=0;t=60' })], [true, false]],
      ['two 503s', [refusal(503), refusal(503)], [true, false, false]],
      ['two network errors', [unreachable, unreachable], [true, false, false]],
    ])(
      'it stays in use when the repeat ends in %s, which says nothing about it',
      async (_case, repeats, sent) => {
        const http = await start();
        hub.on(RECORD_PATH, refusal(401), ...repeats);
        await readRecord(http);
        expect(recordTrail()).toEqual(sent);
        expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
        expect(warnings()).toEqual([]);
      },
    );

    it('it goes unused when the repeat succeeds at its second attempt, which is keyless too', async () => {
      const http = await start();
      hub.on(RECORD_PATH, refusal(401), refusal(503), publicRecord());
      expect(await readRecord(http)).toBe('example-org/example-model');
      expect(recordTrail()).toEqual([true, false, false]);
      expect(await tokenOnSearch(http)).toBeNull();
    });

    it('it stays in use, with no repeat, after a 404', async () => {
      const http = await start();
      hub.on(RECORD_PATH, refusal(404, { 'x-error-code': 'RepoNotFound' }));
      expect(await readRecord(http)).toBe('repo_not_found');
      expect(recordTrail()).toEqual([true]);
      expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    });

    it('it stays in use when the caller leaves before the repeat is answered', async () => {
      const http = await start();
      const caller = new AbortController();
      hub.on(RECORD_PATH, refusal(401), hang);
      const left = http
        .request(RECORD, asModel, createMockContext({ signal: caller.signal }))
        .catch(() => 'left');
      await vi.advanceTimersByTimeAsync(0);
      expect(recordTrail()).toEqual([true, false]);
      caller.abort(new Error('the caller went away'));
      expect(await left).toBe('left');
      expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    });

    it('other requests carry it until the repeat succeeds, and none after', async () => {
      const http = await start();
      const repeat = Promise.withResolvers<Response>();
      hub.on(RECORD_PATH, refusal(401), () => repeat.promise);
      const record = http.request(RECORD, asModel, createMockContext());
      await vi.advanceTimersByTimeAsync(0);
      expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
      repeat.resolve(publicRecord());
      await record;
      expect(await tokenOnSearch(http)).toBeNull();
    });
  });

  describe('for two records at once', () => {
    /** Reads both, each refused with the token before either repeat is answered. */
    async function readBoth(http: HubHttp, ...repeats: Response[]): Promise<unknown[]> {
      const both = Promise.withResolvers<void>();
      const answers = repeats.map(
        (repeat): Reply =>
          () =>
            both.promise.then(() => repeat),
      );
      hub.on(RECORD_PATH, refusal(401), refusal(401), ...answers);
      const outcomes = Promise.allSettled(
        repeats.map(() => http.request(RECORD, asModel, createMockContext())),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(recordTrail()).toEqual([true, true, false, false]);
      both.resolve();
      return (await outcomes).map(({ status }) => status);
    }

    it('it stays in use when both repeats fail', async () => {
      const http = await start();
      expect(await readBoth(http, refusal(401), refusal(401))).toEqual(['rejected', 'rejected']);
      expect(await tokenOnSearch(http)).toBe(FAKE_TOKEN);
    });

    it('it goes unused when one repeat succeeds, whatever the other does', async () => {
      const http = await start();
      expect(await readBoth(http, publicRecord(), refusal(401))).toEqual(['fulfilled', 'rejected']);
      expect(await tokenOnSearch(http)).toBeNull();
      expect(warnings()).toHaveLength(1);
    });

    it('it is logged once when both succeed', async () => {
      const http = await start();
      await readBoth(http, publicRecord(), publicRecord());
      expect(await tokenOnSearch(http)).toBeNull();
      expect(warnings()).toHaveLength(1);
    });
  });

  describe('for a search', () => {
    it.each([401, 403])('it goes unused after a %i, even when the repeat fails', async (status) => {
      const http = await start();
      hub.on(SEARCH_PATH, refusal(status), refusal(status));
      await expect(http.request(SEARCH, asModels, createMockContext())).rejects.toThrow();
      expect(await tokenOnSearch(http)).toBeNull();
      expect(warnings()).toHaveLength(1);
    });

    it('it goes unused before the repeat is answered', async () => {
      const http = await start();
      const repeat = Promise.withResolvers<Response>();
      hub.on(SEARCH_PATH, refusal(401), () => repeat.promise);
      const refused = http.request(SEARCH, asModels, createMockContext());
      await vi.advanceTimersByTimeAsync(0);
      expect(await tokenOnSearch(http)).toBeNull();
      repeat.resolve(Response.json([]));
      await refused;
    });
  });
});
