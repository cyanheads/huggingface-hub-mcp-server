/**
 * @fileoverview A small huggingface.co, dataset viewer included, that answers every kind of request this server makes, from recorded data. Importing this module puts it behind the global `fetch` of the process, so nothing in that process reaches the network.
 *
 * It serves the suites that run every tool: the contract suite loads it into the server's process with `bun --preload`, and the smoke and fuzz suites import it into their own. A test of one tool scripts each answer with `tool-harness.ts` instead.
 * @module tests/helpers/stand-in-hub
 */

import { readFileSync } from 'node:fs';
import viewer from '../fixtures/huggingface-hub/dataset-viewer.json' with { type: 'json' };
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import evaluationModel from '../fixtures/huggingface-hub/evaluation-model.json' with {
  type: 'json',
};
import { MISSING_REPO } from '../fixtures/huggingface-hub/example-calls.js';
import leaderboard from '../fixtures/huggingface-hub/leaderboard.json' with { type: 'json' };
import recordDataset from '../fixtures/huggingface-hub/record-dataset.json' with { type: 'json' };
import recordModel from '../fixtures/huggingface-hub/record-model.json' with { type: 'json' };
import recordSpace from '../fixtures/huggingface-hub/record-space.json' with { type: 'json' };
import refs from '../fixtures/huggingface-hub/refs.json' with { type: 'json' };
import scan from '../fixtures/huggingface-hub/scan-flagged.json' with { type: 'json' };
import datasets from '../fixtures/huggingface-hub/search-datasets.json' with { type: 'json' };
import models from '../fixtures/huggingface-hub/search-models.json' with { type: 'json' };
import spaces from '../fixtures/huggingface-hub/search-spaces.json' with { type: 'json' };
import hardware from '../fixtures/huggingface-hub/space-hardware.json' with { type: 'json' };
import tree from '../fixtures/huggingface-hub/tree.json' with { type: 'json' };
import datasetTags from '../fixtures/huggingface-hub/vocabulary-datasets.json' with {
  type: 'json',
};
import modelTags from '../fixtures/huggingface-hub/vocabulary-models.json' with { type: 'json' };

const HUB_ORIGIN = 'https://huggingface.co';
const VIEWER_ORIGIN = 'https://datasets-server.huggingface.co';
const COMMIT = '41f01f3fe87f28c78e2fbf8b568835947dd65ed9';

const CARD = readFileSync(
  new URL('../fixtures/huggingface-hub/card-short.md', import.meta.url),
  'utf8',
);

/** What `whoami-v2` says of a classic read token, which this server does not use. */
const READ_TOKEN = {
  type: 'user',
  name: 'example-user',
  auth: { type: 'access_token', accessToken: { displayName: 'read', role: 'read' } },
};

/** The one account there is. A search by any other author matches nothing. */
const ORGANIZATION = 'example-org';

/** The overview of an account, whose name the Hub finds in any case. */
function accountAt(pathname: string): Response | undefined {
  const [, kind, name] = /^\/api\/(organizations|users)\/([^/]+)\/overview$/.exec(pathname) ?? [];
  if (kind === 'users') return new Response(errors.userNotFound.body, errors.userNotFound);
  if (kind === undefined) return;
  return name?.toLowerCase() === ORGANIZATION
    ? Response.json({ name: ORGANIZATION })
    : new Response(errors.organizationNotFound.body, errors.organizationNotFound);
}

/** The JSON behind each API path, by the first pattern that fits. */
const API_BODIES: readonly (readonly [path: RegExp, body: object])[] = [
  [/^\/api\/whoami-v2$/, READ_TOKEN],
  [/^\/api\/models$/, models],
  [/^\/api\/datasets$/, datasets],
  [/^\/api\/spaces$/, spaces],
  [/^\/api\/spaces\/hardware$/, hardware],
  [/^\/api\/models-tags-by-type$/, modelTags],
  [/^\/api\/datasets-tags-by-type$/, datasetTags],
  [/^\/api\/\w+\/[^/]+(?:\/[^/]+)?\/scan$/, scan],
  [/^\/api\/datasets\/[^/]+\/[^/]+\/leaderboard$/, leaderboard],
  [/^\/api\/\w+\/[^/]+(?:\/[^/]+)?\/refs$/, refs],
  [/^\/api\/\w+\/[^/]+(?:\/[^/]+)?\/treesize\//, { path: '/', size: 7 }],
  [/^\/api\/\w+\/[^/]+(?:\/[^/]+)?\/tree\//, tree],
  [/^\/api\/models\//, recordModel],
  [/^\/api\/datasets\//, recordDataset],
  [/^\/api\/spaces\//, recordSpace],
];

/** What the dataset viewer sends. It has one dataset, knows the columns of its configuration `cola`, and answers `/rows`, `/search`, and `/filter` for `cola`/`train`. */
function viewerAnswer({ pathname, searchParams }: URL): Response | undefined {
  const config = searchParams.get('config');
  const split = searchParams.get('split');
  if (pathname === '/size') return Response.json(viewer.size.body, viewer.size);
  if (pathname === '/info') {
    const recorded = config === 'cola' ? viewer.info : viewer.refused.unknownConfig;
    return Response.json(recorded.body, recorded);
  }
  if (pathname === '/rows' || pathname === '/search' || pathname === '/filter') {
    if (config !== 'cola' || split !== 'train') {
      return Response.json(viewer.refused.unknownConfig.body, viewer.refused.unknownConfig);
    }
    const recorded =
      pathname === '/search' ? viewer.search : pathname === '/filter' ? viewer.filter : viewer.rows;
    return Response.json(recorded.body, recorded);
  }
  return;
}

/** What the Hub sends for one address. A list has a first page and an empty second one. Undefined when this server has no business there. */
export function answerFor(url: URL): Response | undefined {
  const { origin, pathname, searchParams } = url;
  if (origin === VIEWER_ORIGIN) return viewerAnswer(url);
  if (origin !== HUB_ORIGIN) return;
  if (pathname.includes(`/${MISSING_REPO.repo_id}`)) {
    return new Response(errors.repoNotFound.body, errors.repoNotFound);
  }
  if (pathname.includes('/raw/')) {
    return new Response(
      pathname.endsWith('README.md') ? CARD : '{\n  "model_type": "whisper"\n}\n',
      { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-repo-commit': COMMIT } },
    );
  }
  // A model's results are asked for at the address of its record.
  if (searchParams.getAll('expand[]').join() === 'evalResults') {
    return Response.json(evaluationModel);
  }
  const account = accountAt(pathname);
  if (account) return account;
  const body = API_BODIES.find(([path]) => path.test(pathname))?.[1];
  if (!body) return;
  if (!searchParams.has('limit')) return Response.json(body);
  const isOtherAuthor = (searchParams.get('author') ?? ORGANIZATION) !== ORGANIZATION;
  if (searchParams.has('cursor') || isOtherAuthor) return Response.json([]);
  const next = new URL(url);
  next.searchParams.set('cursor', 'bmV4dA==');
  return Response.json(body, { headers: { link: `<${next.href}>; rel="next"` } });
}

/** One request, as {@link requests} keeps it and the log gives it. It says whether a token was sent, never which. */
export interface LoggedRequest {
  hasToken: boolean;
  url: string;
  userAgent: string | null;
}

/** Every request of this process, in order. */
export const requests: LoggedRequest[] = [];

/** When this is set, each request is also written to stderr, as a line of JSON behind this prefix. */
const LOG_PREFIX = process.env.STAND_IN_HUB_LOG;

globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  const { headers, url } = new Request(...args);
  const logged: LoggedRequest = {
    hasToken: headers.has('authorization'),
    url,
    userAgent: headers.get('user-agent'),
  };
  requests.push(logged);
  if (LOG_PREFIX) process.stderr.write(`${LOG_PREFIX}${JSON.stringify(logged)}\n`);

  const answer = answerFor(new URL(url));
  if (answer) return answer;
  throw new TypeError(`The stand-in Hub has no answer for ${url}`);
}) as typeof fetch;
