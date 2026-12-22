/**
 * @fileoverview The only call site for huggingface.co: builds every URL, paces and retries requests, decides which ones carry `HF_TOKEN`, and turns each failure into this server's own error.
 * @module services/huggingface-hub/http
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  forbidden,
  internalError,
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  type FetchWithTimeoutOptions,
  fetchWithTimeout,
  type Pacer,
  type RequestContext,
  requestContextService,
  withExtra,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import type { Loaded } from './cache.js';
import { HubToken } from './hub-token.js';
import type { RepoRef } from './types.js';

const HUB_ORIGIN = 'https://huggingface.co';
const ATTEMPT_TIMEOUT_MS = 15_000;
const TOTAL_TIMEOUT_MS = 30_000;
/** Longest wait for a slot, and longest `Retry-After` that is waited out. */
const MAX_WAIT_MS = 10_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** A renamed repository takes one. */
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

/** A quota the Hub counts on its own. Cards and files are `files`, everything else is `api`. */
export type Quota = 'api' | 'files';

const ACCEPT: Readonly<Record<Quota, string>> = { api: 'application/json', files: 'text/plain' };

/** Whom a request is for: its log bindings, and the signal that withdraws it. A handler's `ctx` is one. */
export type HubScope = RequestContext & { readonly signal: AbortSignal };

/** One GET, as the service builds it. */
export interface HubRequest {
  /** Names the request in errors and logs, such as `model search`. */
  operation: string;
  query?: readonly (readonly [name: string, value: string])[];
  quota: Quota;
  /** Path segments, unencoded. */
  segments: readonly string[];
  /** The repository the request addresses. Absent on searches and vocabulary lists. */
  target?: { path?: string | undefined; repo: RepoRef; revision?: string };
}

/** A complete response. */
export interface HubAnswer {
  body: Uint8Array;
  headers: Headers;
  /** The address the request ended on, after any redirect. */
  url: URL;
}

/** Turns an answer into a result. */
export interface AnswerReader<T> {
  /** A `ServiceUnavailable` this throws is retried, unless it carries `retryable: false`. */
  read: (answer: HubAnswer) => T;
  /**
   * Lists every repository a result names. Only a request read with this may carry `HF_TOKEN`, because a result that names a private repository has to be thrown away.
   */
  repositories?: (result: T) => readonly { private?: boolean | undefined }[];
}

/** The parts of the fetch helper's error for a non-2xx answer that its classification reads. */
const HttpFailureSchema = z.object({
  status: z.number(),
  retryAfter: z.string().optional(),
  headers: z
    .object({
      location: z.string().optional(),
      ratelimit: z.string().optional(),
      'x-error-code': z.string().optional(),
      'x-error-message': z.string().optional(),
    })
    .default({}),
});

/**
 * Builds a Hub URL with each segment encoded on its own, so a revision's `/` becomes `%2F`.
 *
 * @throws {McpError} `InternalError` when parsing changes the path, as it does for a `..` segment, which encoding leaves alone.
 */
export function buildHubUrl(
  segments: readonly string[],
  query: readonly (readonly [name: string, value: string])[] = [],
): URL {
  const path = `/${segments.map(encodeURIComponent).join('/')}`;
  const url = new URL(HUB_ORIGIN + path);
  if (url.origin !== HUB_ORIGIN || url.pathname !== path) {
    throw internalError('A Hugging Face address did not survive URL parsing.');
  }
  for (const [name, value] of query) url.searchParams.append(name, value);
  return url;
}

/** Seconds until the quota window resets, from `RateLimit: "api";r=0;t=118`, else from `Retry-After`. */
function secondsToReset(
  rateLimit: string | undefined,
  retryAfter: string | undefined,
): number | undefined {
  const seconds = /;\s*t=(\d+)/.exec(rateLimit ?? '')?.[1] ?? /^\d+$/.exec(retryAfter ?? '')?.[0];
  if (seconds !== undefined) return Math.max(1, Number(seconds));
  const date = Date.parse(retryAfter ?? '');
  return Number.isNaN(date) ? undefined : Math.max(1, Math.ceil((date - Date.now()) / 1_000));
}

/**
 * Turns a failed fetch into this server's own error, keeping the original as `cause` only: its message and headers are the Hub's, and the Hub's 401 text would read as an authentication failure. An abort and an error raised here pass through unchanged.
 */
export function classifyFailure(req: HubRequest, error: unknown): unknown {
  if (!(error instanceof McpError)) return error;
  const { operation, target } = req;
  const because = { cause: error };

  switch (error.data?.errorSource ?? error.data?.reason) {
    case 'FetchTimeout':
      return timeout(
        `Hugging Face did not finish the ${operation} within ${ATTEMPT_TIMEOUT_MS / 1_000} seconds.`,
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
  const entryMissing = status === 404 && hubCode === 'EntryNotFound';
  if ((status === 400 || entryMissing) && req.query?.some(([name]) => name === 'cursor')) {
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

/** Whether the Hub refused the credentials a request carried. */
const isRefusal = (error: unknown): boolean =>
  error instanceof McpError && (error.data?.status === 401 || error.data?.status === 403);

/**
 * Where a redirect leads, or undefined when `error` is another failure. Only the Hub is ever asked: another site's answer would say nothing about a repository.
 *
 * @throws {McpError} `ServiceUnavailable` when the redirect leaves the Hub.
 */
function redirectTarget(error: unknown, from: URL): URL | undefined {
  if (!(error instanceof McpError)) return;
  const { data } = HttpFailureSchema.safeParse(error.data);
  const location = data?.headers.location;
  if (!data || location === undefined || !REDIRECT_STATUSES.includes(data.status)) return;
  const target = URL.canParse(location, from) ? new URL(location, from) : undefined;
  if (target?.origin === HUB_ORIGIN) return target;
  throw serviceUnavailable(
    'Hugging Face redirected this request to another site.',
    { retryable: false },
    { cause: error },
  );
}

/** Reads a body of at most {@link MAX_BODY_BYTES}. Leaving the loop early cancels the rest of it. */
async function readBody(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) {
      throw serviceUnavailable('Hugging Face sent a response too large for this server to read.', {
        retryable: false,
      });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(answer: HubAnswer, operation: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(answer.body));
  } catch (cause) {
    throw serviceUnavailable(
      `Hugging Face answered the ${operation} with something other than JSON.`,
      undefined,
      { cause },
    );
  }
}

/** Reads an API answer through its schema. A body that is not JSON is worth a retry; one of another shape is not. */
export function readJson<T>(answer: HubAnswer, schema: z.ZodType<T>, operation: string): T {
  const parsed = schema.safeParse(parseJson(answer, operation));
  if (parsed.success) return parsed.data;
  throw serviceUnavailable(
    `Hugging Face answered the ${operation} in a form this server does not recognize.`,
    { retryable: false },
    { cause: parsed.error },
  );
}

/** The short window keeps one busy caller from spending the Hub's 5-minute quota in seconds. */
const createHubPacer = (name: string, perHalfMinute: number, perWindow: number): Pacer =>
  createPacer({
    name,
    limits: [
      { requests: perHalfMinute, perMs: 30_000 },
      { requests: perWindow, perMs: 300_000 },
    ],
    maxConcurrent: 4,
    cooldown: { baseMs: 2_000, maxMs: 300_000 },
  });

export class HubHttp {
  readonly #keylessPacers: Readonly<Record<Quota, Pacer>> = {
    api: createHubPacer('hub-api', 60, 480),
    files: createHubPacer('hub-files', 300, 2_900),
  };
  readonly #token: HubToken;
  /** Paces the token owner's quota. Created when the token is first accepted. */
  #tokenPacer: Pacer | undefined;
  readonly #userAgent: string;

  constructor(options: { token: string | undefined; version: string }) {
    this.#userAgent = `huggingface-hub-mcp-server/${options.version} (+https://github.com/cyanheads/huggingface-hub-mcp-server)`;
    this.#token = new HubToken(options.token, (token) => this.#readIdentity(token));
  }

  /**
   * Sends one GET, retrying a transient failure once within 30 seconds overall.
   *
   * @throws {McpError} An error whose `data.reason` a tool declares, or a baseline `Timeout`, `ServiceUnavailable`, or `InternalError`. When `scope.signal` aborts, whatever the abort raised.
   */
  async request<T>(req: HubRequest, reader: AnswerReader<T>, scope: HubScope): Promise<Loaded<T>> {
    let pacer = this.#keylessPacers[req.quota];
    try {
      return await withRetry(
        async ({ signal }) => {
          const attempt = { ...withExtra(scope, { hubRequest: req.operation }), signal };
          const { read, repositories } = reader;
          const token = repositories && (await this.#token.get(signal));
          if (repositories && token !== undefined) {
            this.#tokenPacer ??= createHubPacer('hub-api-token', 120, 960);
            pacer = this.#tokenPacer;
            const loaded = await pacer.run(
              () => this.#sendWithToken(req, { read, repositories }, attempt, token),
              { signal, maxWaitMs: MAX_WAIT_MS },
            );
            if (loaded) return loaded;
            this.#token.setAside();
          }
          pacer = this.#keylessPacers[req.quota];
          return await pacer.run(() => this.#sendKeyless(req, read, attempt), {
            signal,
            maxWaitMs: MAX_WAIT_MS,
          });
        },
        {
          operation: req.operation,
          context: scope,
          signal: scope.signal,
          maxRetries: 1,
          baseDelayMs: 500,
          maxDelayMs: MAX_WAIT_MS,
          deadlineMs: TOTAL_TIMEOUT_MS,
        },
      );
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== JsonRpcErrorCode.RateLimited) throw error;
      // A 429 can come without a wait, and the gate it closed then has one.
      const retryAfter =
        error.data?.retryAfter ?? Math.max(1, Math.ceil(pacer.cooldown.remainingMs / 1_000));
      throw rateLimited(
        error.data?.reason === 'pacer_shed'
          ? "This server's share of the Hugging Face quota is spent for now."
          : error.message,
        { reason: 'rate_limited', retryAfter },
        { cause: error },
      );
    }
  }

  /** Rejects the calls still waiting for a slot and clears the pacers' timers. */
  dispose(): void {
    this.#keylessPacers.api.dispose();
    this.#keylessPacers.files.dispose();
    this.#tokenPacer?.dispose();
  }

  async #sendKeyless<T>(
    req: HubRequest,
    read: AnswerReader<T>['read'],
    scope: HubScope,
  ): Promise<Loaded<T>> {
    const answer = await this.#fetch(req, scope).catch((error: unknown) => {
      throw classifyFailure(req, error);
    });
    return { value: read(answer), sizeBytes: answer.body.byteLength };
  }

  /** Undefined when the answer shows that the token has private access: a refusal, or a repository not marked public. */
  async #sendWithToken<T>(
    req: HubRequest,
    { read, repositories }: Required<AnswerReader<T>>,
    scope: HubScope,
    token: string,
  ): Promise<Loaded<T> | undefined> {
    let answer: HubAnswer;
    try {
      answer = await this.#fetch(req, scope, token);
    } catch (error) {
      if (isRefusal(error)) return;
      throw classifyFailure(req, error);
    }
    const value = read(answer);
    const allPublic = repositories(value).every((repo) => repo.private === false);
    return allPublic ? { value, sizeBytes: answer.body.byteLength } : undefined;
  }

  /** Runs outside the pacers, so that a 429 on the owner's quota cannot close the keyless gate. */
  async #readIdentity(token: string): Promise<unknown> {
    const operation = 'HF_TOKEN check';
    const scope = {
      ...requestContextService.createRequestContext({ operation }),
      signal: new AbortController().signal,
    };
    const answer = await this.#fetch(
      { operation, quota: 'api', segments: ['api', 'whoami-v2'] },
      scope,
      token,
    );
    return parseJson(answer, operation);
  }

  /** One attempt, redirects within the Hub included. Its errors are the fetch helper's own and may quote the Hub. */
  async #fetch(req: HubRequest, scope: HubScope, token?: string): Promise<HubAnswer> {
    const init: FetchWithTimeoutOptions = {
      headers: {
        Accept: ACCEPT[req.quota],
        'User-Agent': this.#userAgent,
        ...(token !== undefined && { Authorization: `Bearer ${token}` }),
      },
      redirect: 'manual',
      signal: scope.signal,
      expectedStatuses: [...REDIRECT_STATUSES, 400, 401, 403, 404, 429],
      errorHeaders: ['location', 'x-error-code', 'x-error-message', 'ratelimit'],
    };
    let url = buildHubUrl(req.segments, req.query);
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      try {
        const response = await fetchWithTimeout(url, ATTEMPT_TIMEOUT_MS, scope, init);
        return { body: await readBody(response), headers: response.headers, url };
      } catch (error) {
        const target = redirectTarget(error, url);
        if (!target) throw error;
        url = target;
      }
    }
    throw serviceUnavailable(
      `Hugging Face redirected the ${req.operation} more than ${MAX_REDIRECTS} times.`,
      { retryable: false },
    );
  }
}
