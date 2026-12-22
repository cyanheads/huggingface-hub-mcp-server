/**
 * @fileoverview A scripted stand-in for huggingface.co, placed behind the global `fetch`. Tests say what each address answers; a request nothing was scripted for fails the test, and so does a scripted reply that nothing asked for.
 * @module tests/helpers/hub-fetch
 */

import {
  createFetchMock,
  type FetchMockResponder,
  type FetchMockRoute,
} from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach } from 'vitest';

const HUB_ORIGIN = 'https://huggingface.co';

/** One answer: a `Response`, which can be scripted any number of times, or a function of the request. */
export type Reply = FetchMockResponder;

/** A request as it left the process. */
export interface SentRequest {
  /** The `Authorization` header; undefined when the request had none. */
  readonly authorization: string | undefined;
  readonly headers: Headers;
  /** The path, percent-encoded as sent. */
  readonly path: string;
  /** Decoded query parameters, in the order sent. */
  readonly query: readonly (readonly [name: string, value: string])[];
  readonly url: string;
}

export interface HubFetch {
  /**
   * Scripts the next answers of one address, one reply per request. The query string plays no part in the match; assert it through {@link requests}.
   *
   * @param address - A path on the Hub, percent-encoded as it is sent, or a full URL for another site.
   */
  on: (address: string, ...replies: Reply[]) => void;
  /** Every request of the running test in the order sent, each redirect hop included. */
  readonly requests: readonly SentRequest[];
}

/**
 * Installs the stand-in for a whole test file. Call it once, at the top level. Each test starts with nothing scripted and nothing recorded.
 *
 * ```ts
 * const hub = scriptHub();
 *
 * it('reads the second page', async () => {
 *   hub.on('/api/models', Response.json([]));
 *   await search({ cursor: 'abc' });
 *   expect(hub.requests[0]?.query).toContainEqual(['cursor', 'abc']);
 * });
 * ```
 */
export function scriptHub(): HubFetch {
  const mock = createFetchMock();
  const scripted: { address: string; route: FetchMockRoute }[] = [];
  // Installed until the file ends, so that a request a test left behind cannot reach the network.
  mock.install();
  afterAll(() => mock.restore());

  afterEach(() => {
    const answered = new Set(mock.calls.map(({ route }) => route));
    const problems = [
      ...mock.calls
        .filter(({ route }) => route === undefined)
        .map(({ request }) => `No reply was scripted for ${request.url}`),
      ...scripted
        .filter(({ route }) => !answered.has(route))
        .map(({ address }) => `A reply scripted for ${address} was never requested`),
    ];
    mock.reset();
    scripted.length = 0;
    if (problems.length === 0) return;
    const counted = [...Map.groupBy(problems, (problem) => problem)].map(
      ([problem, same]) => `${problem} (${same.length}x)`,
    );
    throw new Error(counted.join('\n'));
  });

  return {
    on(address, ...replies) {
      const { origin, pathname } = new URL(address, HUB_ORIGIN);
      for (const respond of replies) {
        const route: FetchMockRoute = {
          match: (request) => {
            const url = new URL(request.url);
            return url.origin === origin && url.pathname === pathname;
          },
          once: true,
          respond,
        };
        scripted.push({ address, route });
        mock.route(route);
      }
    },
    get requests() {
      return mock.calls.map(({ request: { headers, url } }): SentRequest => {
        const { pathname, searchParams } = new URL(url);
        return {
          authorization: headers.get('authorization') ?? undefined,
          headers,
          path: pathname,
          query: [...searchParams],
          url,
        };
      });
    },
  };
}

/** Never answers. Fails with the abort reason once the request is given up, as `fetch` does. */
export const hang: Reply = ({ signal }) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

/** Fails as `fetch` does when no connection can be made. */
export const unreachable: Reply = () => Promise.reject(new TypeError('fetch failed'));

/** An obviously fake `HF_TOKEN`. */
export const FAKE_TOKEN = 'fake-token-for-tests';

/** What `whoami-v2` says about a fine-grained token created with no permissions, the only kind the server uses. Shaped after the Hub's OpenAPI document, since no token was used to record one. */
export const UNPRIVILEGED_IDENTITY = {
  type: 'user',
  id: '000000000000000000000061',
  name: 'example-user',
  auth: {
    type: 'access_token',
    accessToken: {
      displayName: 'quota only',
      role: 'fineGrained',
      createdAt: '2026-12-01T00:00:00.000Z',
      fineGrained: { canReadGatedRepos: false, global: [], scoped: [] },
    },
  },
};
