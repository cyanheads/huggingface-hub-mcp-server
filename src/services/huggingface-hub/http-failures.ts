/**
 * @fileoverview What a failed fetch means: this server's own error for each answer of the Hub or its dataset viewer, whether a 429 is on the quota that paced the request, and where a redirect leads. Nothing here sends a request.
 * @module services/huggingface-hub/http-failures
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  forbidden,
  internalError,
  McpError,
  notFound,
  rateLimited,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import type { HubRequest, Quota } from './http.js';

/** Redirects the fetch helper hands back unfollowed. */
export const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

/** Whether a quota targets the Hub's dataset viewer host (`datasets-server.huggingface.co`). */
export const isViewerQuota = (quota: Quota): boolean =>
  quota === 'viewer' || quota === 'viewer-query';

/** What the Hub's `RateLimit` header calls each of its quotas. The dataset viewer sends no such header. */
const QUOTA_NAMES: Readonly<Partial<Record<Quota, string>>> = { api: 'api', files: 'resolvers' };

/** The codes with which the dataset viewer reports a fault of the moment. Under any other it says something about the dataset, which a second attempt would only repeat. */
const PASSING_VIEWER_CODES: ReadonlySet<string> = new Set([
  'AuthCheckHubRequestError',
  'UnexpectedApiError',
]);

/** Wraps a failure from a redirected `*.hf.co` storage host so {@link classifyFailure} isolates it from Hub status rules and the `hub-files` pacer. */
export class StorageFetchError extends Error {
  constructor(cause: unknown) {
    super('Storage host request failed.', { cause });
  }
}

/** Destination and Hub metadata carried on a redirect response. */
export interface RedirectHop {
  commit?: string;
  linkedSha256?: string;
  linkedSize?: number;
  url: URL;
}

const LINKED_SHA256 = /^"?([0-9a-f]{64})"?$/i;

/** The parts of the fetch helper's error for a non-2xx answer that its classification reads. */
const HttpFailureSchema = z.object({
  status: z.number(),
  retryAfter: z.number().optional(),
  headers: z
    .object({
      location: z.string().optional(),
      ratelimit: z.string().optional(),
      'x-error-code': z.string().optional(),
      'x-error-message': z.string().optional(),
      'x-linked-etag': z.string().optional(),
      'x-linked-size': z.string().optional(),
      'x-repo-commit': z.string().optional(),
    })
    .default({}),
});

/** Seconds until the quota window resets, from `RateLimit: "api";r=0;t=118`, else from `Retry-After`. */
function secondsToReset(
  rateLimit: string | undefined,
  retryAfter: number | undefined,
): number | undefined {
  const reset = /;\s*t=(\d+)/.exec(rateLimit ?? '')?.[1];
  const seconds = reset === undefined ? retryAfter : Number(reset);
  return seconds === undefined ? undefined : Math.max(1, seconds);
}

/** Whether a 400 is about `inference_provider`. The Hub words a refused `expand[]` field the same way, and names the place of that one alone. */
const refusesProvider = (hubMessage: string): boolean =>
  /invalid option|provider/i.test(hubMessage) && !hubMessage.includes('expand[');

/**
 * Says which of the providers sent the Hub does not know, and which it takes. Its message is the only place that lists them, and leaves out `all`. Nothing but names is taken from it, and when it has none that explain the refusal, neither does this.
 *
 * @param sent - The value of `inference_provider`: names joined by commas.
 */
function unknownProvider(sent: string, hubMessage: string): string {
  const options = /expected one of (.*)/.exec(hubMessage)?.[1] ?? '';
  const names = new Set([...options.matchAll(/"([a-z0-9-]+)"/g)].map(([, name]) => name));
  const unknown = sent.split(',').filter((name) => name !== 'all' && !names.has(name));
  if (names.size === 0 || unknown.length === 0) {
    return `Hugging Face did not accept the inference provider "${sent}".`;
  }
  return `Hugging Face has no inference provider ${unknown.map((name) => `"${name}"`).join(', ')}. The names it takes include ${[...names].join(', ')}, and all for any of them.`;
}

/**
 * Classifies a failure from a redirected `*.hf.co` storage host as `ServiceUnavailable` — never as a Hub repository reason or `rate_limited`, so storage errors cannot misreport repo state or close the `hub-files` pacer.
 */
function classifyStorageFailure(
  req: HubRequest,
  cause: unknown,
  attemptTimeoutMs: number,
): unknown {
  if (!(cause instanceof McpError)) return cause;
  const { operation } = req;
  const because = { cause };

  switch (cause.data?.errorSource ?? cause.data?.reason) {
    case 'FetchTimeout':
      return serviceUnavailable(
        `Hugging Face file storage did not finish the ${operation} within ${attemptTimeoutMs / 1_000} seconds.`,
        undefined,
        because,
      );
    case 'FetchNetworkErrorWrapper':
      return serviceUnavailable(
        `Hugging Face file storage could not be reached for the ${operation}.`,
        undefined,
        because,
      );
  }

  const failure = HttpFailureSchema.safeParse(cause.data);
  if (!failure.success) return cause;
  const { status } = failure.data;
  const isTransient = status === 408 || status === 429 || (status >= 500 && status !== 501);
  return serviceUnavailable(
    `Hugging Face file storage failed to answer the ${operation} request (HTTP ${status}).`,
    isTransient ? undefined : { retryable: false },
    because,
  );
}

/**
 * Turns a failed fetch into this server's own error, keeping the original as `cause` only: its message and headers are the Hub's, and the Hub's 401 text would read as an authentication failure. The names of inference providers are the one thing quoted from it. An abort and an error raised here pass through unchanged.
 *
 * @param attemptTimeoutMs - The time one attempt was given.
 */
export function classifyFailure(
  req: HubRequest,
  error: unknown,
  attemptTimeoutMs: number,
): unknown {
  if (error instanceof StorageFetchError) {
    return classifyStorageFailure(req, error.cause, attemptTimeoutMs);
  }
  if (!(error instanceof McpError)) return error;
  const { operation, target } = req;
  const because = { cause: error };

  switch (error.data?.errorSource ?? error.data?.reason) {
    case 'FetchTimeout':
      return timeout(
        `Hugging Face did not finish the ${operation} within ${attemptTimeoutMs / 1_000} seconds.`,
        undefined,
        because,
      );
    case 'FetchNetworkErrorWrapper':
      return serviceUnavailable(
        `Hugging Face could not be reached for the ${operation}.`,
        undefined,
        because,
      );
  }

  const failure = HttpFailureSchema.safeParse(error.data);
  if (!failure.success) return error;
  const { headers, retryAfter, status } = failure.data;
  const hubCode = headers['x-error-code'];
  const repo = target ? `${target.repo.type} ${target.repo.id}` : 'repository';
  // A request that names no revision reads the head of `main`.
  const revision = target?.revision ?? 'main';

  if (status === 429) {
    const seconds = secondsToReset(headers.ratelimit, retryAfter);
    return rateLimited(
      'Hugging Face is refusing requests from this server until its quota resets.',
      { reason: 'rate_limited', ...(seconds !== undefined && { retryAfter: seconds }) },
      because,
    );
  }
  if (isViewerQuota(req.quota) && hubCode && !PASSING_VIEWER_CODES.has(hubCode)) {
    return new McpError(
      error.code,
      `Hugging Face's dataset viewer has no answer to the ${operation} request (HTTP ${status}).`,
      { reason: 'viewer_refused', retryable: false, viewerCode: hubCode },
      because,
    );
  }
  if (status === 404 && req.account !== undefined) {
    return notFound(
      `Hugging Face found nothing for the ${operation} of "${req.account}".`,
      { reason: 'account_not_found' },
      because,
    );
  }
  if (status === 403 && headers['x-error-message'] === 'Access to this resource is disabled.') {
    return forbidden(
      `Hugging Face has disabled access to the ${repo}.`,
      { reason: 'repo_disabled' },
      because,
    );
  }
  if ((status === 401 || status === 403) && hubCode === 'GatedRepo') {
    return forbidden(
      `The ${repo} is gated, and Hugging Face gives this content only to accounts with approval.`,
      { reason: 'repo_gated' },
      because,
    );
  }
  if (
    (hubCode === 'RepoNotFound' && (status === 401 || status === 404)) ||
    (target && status === 401 && hubCode === undefined)
  ) {
    return notFound(
      `Hugging Face has no public ${repo}. It may be missing or private.`,
      { reason: 'repo_not_found' },
      because,
    );
  }
  if (status === 404 && hubCode === 'RevisionNotFound') {
    return notFound(
      `The ${repo} has no revision "${revision}".`,
      { reason: 'revision_not_found' },
      because,
    );
  }
  const sent = new Map(req.query);
  const provider = sent.get('inference_provider');
  const hubMessage = headers['x-error-message'] ?? '';
  if (status === 400 && provider !== undefined && refusesProvider(hubMessage)) {
    return validationError(
      unknownProvider(provider, hubMessage),
      { reason: 'unknown_inference_provider' },
      because,
    );
  }
  const entryMissing = status === 404 && hubCode === 'EntryNotFound';
  // Beside a provider, a 400 can be about either one, so there the Hub has to name the cursor.
  const refusesCursor =
    sent.has('cursor') && (provider === undefined || /cursor/i.test(hubMessage));
  if ((status === 400 || entryMissing) && refusesCursor) {
    return validationError(
      'Hugging Face did not accept this cursor.',
      { reason: 'invalid_cursor' },
      because,
    );
  }
  if (entryMissing) {
    return notFound(
      `The ${repo} has no ${req.quota === 'files' ? 'file' : 'folder'} "${target?.path ?? '/'}" at revision "${revision}".`,
      { reason: 'path_not_found' },
      because,
    );
  }
  if (status === 400) {
    return internalError(
      `Hugging Face does not accept the ${operation} request this server built.`,
      undefined,
      because,
    );
  }
  if (status === 408 || status === 504) {
    return timeout(
      `Hugging Face ran out of time on the ${operation} request (HTTP ${status}).`,
      undefined,
      because,
    );
  }
  if (status >= 500) {
    return serviceUnavailable(
      `Hugging Face failed to answer the ${operation} request (HTTP ${status}).`,
      status === 501 ? { retryable: false } : undefined,
      because,
    );
  }
  return new McpError(
    error.code,
    `Hugging Face refused the ${operation} request (HTTP ${status}).`,
    { retryable: false },
    because,
  );
}

/** Whether the Hub refused a request, for its credentials or whoever sends it. */
export const isRefusal = (error: unknown): boolean =>
  error instanceof McpError && (error.data?.status === 401 || error.data?.status === 403);

/** Whether a failed fetch is a 429 whose `RateLimit` header names a quota, and not the one that paces `req`. */
export function isOnOtherQuota(req: HubRequest, error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  const { data } = HttpFailureSchema.safeParse(error.data);
  if (data?.status !== 429) return false;
  const own = QUOTA_NAMES[req.quota];
  const named = [...(data.headers.ratelimit ?? '').matchAll(/"([^"]+)"/g)].map(([, name]) => name);
  return own !== undefined && named.length > 0 && !named.includes(own);
}

/** Whether `url` is an HTTPS storage host under `*.hf.co` with default port and no userinfo. */
function isStorageHost(url: URL): boolean {
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    return false;
  }
  const labels = url.hostname.split('.');
  return (
    labels.length >= 3 &&
    labels.at(-2) === 'hf' &&
    labels.at(-1) === 'co' &&
    labels.every((label) => label.length > 0)
  );
}

/**
 * Where a redirect leads, or undefined when `error` is another failure. Normally only the host that was asked is followed; with `allowStorageRedirect`, a file read may also follow to a signed `https://*.hf.co` storage host, and once there may never bounce back to `huggingface.co`.
 *
 * @throws {McpError} `ServiceUnavailable` when the redirect leaves the permitted hosts.
 */
export function redirectTarget(
  error: unknown,
  from: URL,
  allowStorageRedirect = false,
): RedirectHop | undefined {
  if (!(error instanceof McpError)) return;
  const { data } = HttpFailureSchema.safeParse(error.data);
  const location = data?.headers.location;
  if (!data || location === undefined || !REDIRECT_STATUSES.includes(data.status)) return;
  const url = URL.parse(location, from);
  const isSameOrigin =
    url !== null && url.origin === from.origin && url.username === '' && url.password === '';
  if (isSameOrigin || (allowStorageRedirect && url !== null && isStorageHost(url))) {
    const commit = data.headers['x-repo-commit'] || undefined;
    const rawSize = data.headers['x-linked-size'];
    const linkedSize = rawSize !== undefined && /^\d+$/.test(rawSize) ? Number(rawSize) : undefined;
    const rawEtag = data.headers['x-linked-etag'];
    const linkedSha256 = rawEtag ? LINKED_SHA256.exec(rawEtag)?.[1]?.toLowerCase() : undefined;
    return {
      url,
      ...(commit !== undefined && { commit }),
      ...(linkedSize !== undefined && { linkedSize }),
      ...(linkedSha256 !== undefined && { linkedSha256 }),
    };
  }
  throw serviceUnavailable(
    'Hugging Face redirected this request to another site.',
    { retryable: false },
    { cause: error },
  );
}
