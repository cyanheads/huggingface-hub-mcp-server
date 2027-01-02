/**
 * @fileoverview Tests for the lookups that explain or correct the names a search was given: when they are sent, what a failure of each kind comes to, and the time they have. What the Hub's answers mean is tested with the service, and the sentences with the notices.
 * @module tests/tools/name-checks.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import { type Answer, json, movedTo, never, quotaSpent, useHub } from '../helpers/tool-harness.js';

const hub = useHub();
const { checkNames, getHubService, resolveBaseModel } = await hub.load(async () => ({
  ...(await import('@/mcp-server/tools/name-checks.js')),
  ...(await import('@/services/huggingface-hub/hub-service.js')),
}));

const EMPTY = { cursor: undefined, page: { rows: [] } };
const MODEL = '/api/models/a/b';
const DATASET = '/api/datasets/a/b';
const ORGANIZATION = '/api/organizations/a/overview';
const USER = '/api/users/a/overview';

let ctx: Context;

beforeEach(() => {
  ctx = createMockContext();
});

afterEach(() => {
  vi.useRealTimers();
});

const recorded = (name: keyof typeof errors) => () => new Response(errors[name].body, errors[name]);
const paths = () => hub.requests().map(({ pathname }) => pathname);

/** What a promise came to, and undefined while it is pending. */
function watch(promise: Promise<unknown>) {
  const outcome: { error?: unknown; value?: unknown } = {};
  promise.then(
    (value) => Object.assign(outcome, { value }),
    (error: unknown) => Object.assign(outcome, { error }),
  );
  return outcome;
}

/** Every way the Hub can fail a lookup, and whether it is asked a second time. */
const FAILURES: [string, Answer, isRetried: boolean][] = [
  ...[400, 403, 404, 409, 410, 422, 451, 501].map((status): [string, Answer, boolean] => [
    `answers ${status}`,
    () => new Response('', { status }),
    false,
  ]),
  ...[408, 500, 502, 503, 504].map((status): [string, Answer, boolean] => [
    `answers ${status} twice`,
    () => new Response('', { status }),
    true,
  ]),
  ['cannot be reached', () => Promise.reject(new TypeError('fetch failed')), true],
  ['sends something other than JSON', () => new Response('<html>'), true],
  ['sends another shape', json([]), false],
  ['redirects to another site', movedTo('https://example.com/x'), false],
  ['never answers', never, false],
];

describe('checkNames', () => {
  const ALL = { author: 'a', trained_on_dataset: 'a/b', uses_dataset: 'c/d', uses_model: 'a/b' };

  it('checks each name of an empty first page', async () => {
    hub.answer(ORGANIZATION, json({ name: 'A' }));
    hub.answer(DATASET, json({ id: 'a/b' }));
    hub.answer('/api/datasets/c/d', recorded('repoNotFound'));
    hub.answer(MODEL, movedTo('/api/models/e/b'));
    hub.answer('/api/models/e/b', json({ id: 'e/b' }));
    expect(await checkNames(ALL, EMPTY, ctx)).toEqual({
      author: { status: 'other', sent: 'a', current: 'A' },
      trained_on_dataset: { status: 'exact', sent: 'a/b' },
      uses_dataset: { status: 'missing', sent: 'c/d' },
      uses_model: { status: 'other', sent: 'a/b', current: 'e/b' },
    });
  });

  it('asks about all of them at once', async () => {
    const answers: (() => void)[] = [];
    const held: Answer = () =>
      new Promise((resolve) => {
        answers.push(() => resolve(new Response('', { status: 403 })));
      });
    for (const path of [ORGANIZATION, DATASET, '/api/datasets/c/d', MODEL]) hub.answer(path, held);
    const pending = checkNames(ALL, EMPTY, ctx);
    await vi.waitFor(() => expect(answers).toHaveLength(4));
    for (const answer of answers) answer();
    await pending;
  });

  it.each([
    ['a page with rows', { cursor: undefined, page: { rows: [{}] } }],
    ['a page after the first', { cursor: 'x', page: { rows: [] } }],
    [
      'a page without rows that has a next one',
      { cursor: undefined, page: { rows: [], hubCursor: 'x' } },
    ],
  ])('asks nothing about %s', async (_case, page) => {
    expect(await checkNames(ALL, page, ctx)).toEqual({});
    expect(hub.requests()).toEqual([]);
  });

  it('asks about missing names once a minute, as long as their empty page is kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    hub.answer(ORGANIZATION, recorded('organizationNotFound'), recorded('organizationNotFound'));
    hub.answer(USER, recorded('userNotFound'), recorded('userNotFound'));
    hub.answer(MODEL, recorded('repoNotFound'), recorded('repoNotFound'));
    const names = { author: 'a', uses_model: 'a/b' };
    const first = await checkNames(names, EMPTY, ctx);
    expect(first).toMatchObject({
      author: { status: 'missing' },
      uses_model: { status: 'missing' },
    });
    vi.setSystemTime(Date.now() + 59_000);
    expect(await checkNames(names, EMPTY, ctx)).toEqual(first);
    expect(hub.requests()).toHaveLength(3);
    vi.setSystemTime(Date.now() + 1_000);
    expect(await checkNames(names, EMPTY, ctx)).toEqual(first);
    expect(hub.requests()).toHaveLength(6);
  });

  it('asks nothing when there is no name', async () => {
    expect(Object.values(await checkNames({}, EMPTY, ctx)).filter(Boolean)).toEqual([]);
    expect(hub.requests()).toEqual([]);
  });

  it('checks a namespace ending in .git like any other account', async () => {
    hub.answer('/api/organizations/a.git/overview', json({ name: 'A.git' }));
    const result = await checkNames({ author: 'a.git' }, EMPTY, ctx);
    expect(result.author).toEqual({ status: 'other', sent: 'a.git', current: 'A.git' });
  });

  it('passes parsed account repository counts through without extra requests', async () => {
    hub.answer(
      '/api/organizations/OldOrg/overview',
      json({ name: 'OldOrg', numModels: 0, numDatasets: 0, numSpaces: 1 }),
    );
    expect((await checkNames({ author: 'OldOrg' }, EMPTY, ctx)).author).toEqual({
      status: 'exact',
      sent: 'OldOrg',
      counts: { model: 0, dataset: 0, space: 1 },
    });
    expect((await checkNames({ author: 'oldorg' }, EMPTY, ctx)).author).toEqual({
      status: 'other',
      sent: 'oldorg',
      current: 'OldOrg',
      counts: { model: 0, dataset: 0, space: 1 },
    });
    expect(hub.requests()).toHaveLength(1);
  });

  it.each([...FAILURES, ['refuses it for the quota', () => quotaSpent(118), false] as const])(
    'leaves a name unchecked when the Hub %s, and keeps what it said of the others',
    async (_case, answer, isRetried) => {
      vi.useFakeTimers();
      hub.answer(DATASET, ...(isRetried ? [answer, answer] : [answer]));
      hub.answer(ORGANIZATION, json({ name: 'A' }));
      const outcome = watch(checkNames({ author: 'a', trained_on_dataset: 'a/b' }, EMPTY, ctx));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(outcome.value).toMatchObject({
        author: { status: 'other', current: 'A' },
        trained_on_dataset: { status: 'unchecked', sent: 'a/b' },
      });
    },
  );

  it.each<[string, Answer]>([
    ['refused', () => new Response('', { status: 403 })],
    ['met by a spent quota', () => quotaSpent(118)],
  ])('leaves an author unchecked when the lookup of a user is %s', async (_case, answer) => {
    hub.answer(ORGANIZATION, recorded('organizationNotFound'));
    hub.answer(USER, answer);
    expect((await checkNames({ author: 'a' }, EMPTY, ctx)).author).toEqual({
      status: 'unchecked',
      sent: 'a',
    });
  });

  it('has 5 seconds in all, however many names there are and requests each takes', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const delayed =
      (ms: number, answer: (url: URL) => Response): Answer =>
      async (url) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return answer(url);
      };
    const hangs: Answer = (url, signal) => {
      signals.push(signal);
      return never(url, signal);
    };
    // The author's third request starts 4 seconds in, and has the last second alone.
    hub.answer(ORGANIZATION, delayed(2_000, recorded('organizationNotFound')));
    hub.answer(USER, delayed(2_000, movedTo('/api/users/A/overview')));
    hub.answer('/api/users/A/overview', hangs);
    hub.answer(MODEL, hangs);
    hub.answer('/api/datasets/c/d', hangs);
    const outcome = watch(
      checkNames({ author: 'a', uses_model: 'a/b', uses_dataset: 'c/d' }, EMPTY, ctx),
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(outcome).toEqual({});
    expect(signals.map(({ aborted }) => aborted)).toEqual([false, false, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.value).toMatchObject({
      author: { status: 'unchecked', sent: 'a' },
      uses_model: { status: 'unchecked', sent: 'a/b' },
      uses_dataset: { status: 'unchecked', sent: 'c/d' },
    });
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true, true]);
  });

  it('counts the wait for a slot, and then sends nothing', async () => {
    vi.useFakeTimers();
    // Four requests hold every slot until long after the lookup is given up.
    const busy = ['m1', 'm2', 'm3', 'm4'].map((name) => `busy/${name}`);
    for (const id of busy) hub.answer(`/api/models/${id}`, never);
    const caller = new AbortController();
    const others = createMockContext({ signal: caller.signal });
    const holding = Promise.allSettled(
      busy.map((id) => getHubService().getRepo({ type: 'model', id }, others)),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.requests()).toHaveLength(4);

    const outcome = watch(checkNames({ uses_model: 'a/b' }, EMPTY, ctx));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(outcome).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.value).toMatchObject({ uses_model: { status: 'unchecked' } });
    expect(paths()).not.toContain(MODEL);

    caller.abort();
    await holding;
  });

  it('ends with the call when the caller cancels', async () => {
    const caller = new AbortController();
    hub.answer(ORGANIZATION, never);
    hub.answer(MODEL, () => {
      caller.abort();
      return new Response('', { status: 403 });
    });
    await expect(
      checkNames(
        { author: 'a', uses_model: 'a/b' },
        EMPTY,
        createMockContext({ signal: caller.signal }),
      ),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});

describe('resolveBaseModel', () => {
  it.each<[string, Answer[], object]>([
    ['the ID itself when it is current', [json({ id: 'a/b' })], { status: 'exact', sent: 'a/b' }],
    ['a missing one as it is', [recorded('repoNotFound')], { status: 'missing', sent: 'a/b' }],
  ])('sends %s', async (_case, answers, check) => {
    hub.answer(MODEL, ...answers);
    expect(await resolveBaseModel('a/b', ctx)).toEqual(check);
  });

  it('gives the current ID of a former one, and keeps the former one', async () => {
    hub.answer(MODEL, movedTo('/api/models/e/b'));
    hub.answer('/api/models/e/b', json({ id: 'e/b' }));
    expect(await resolveBaseModel('a/b', ctx)).toEqual({
      status: 'other',
      sent: 'a/b',
      current: 'e/b',
    });
  });

  it.each(FAILURES)('sends the ID unchecked when the Hub %s', async (_case, answer, isRetried) => {
    vi.useFakeTimers();
    hub.answer(MODEL, ...(isRetried ? [answer, answer] : [answer]));
    const outcome = watch(resolveBaseModel('a/b', ctx));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(outcome.value).toEqual({ status: 'unchecked', sent: 'a/b' });
  });

  it('throws when the quota is spent', async () => {
    hub.answer(MODEL, quotaSpent(118));
    await expect(resolveBaseModel('a/b', ctx)).rejects.toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 118 },
    });
  });
});
