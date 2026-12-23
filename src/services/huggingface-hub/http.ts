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
/** What the Hub's `RateLimit` header calls each quota. */
const QUOTA_NAMES: Readonly<Record<Quota, string>> = { api: 'api', files: 'resolvers' };

/** Whom a request is for: its log bindings, and the signal that withdraws it. A handler's `ctx` is one. */
export type HubScope = RequestContext & { readonly signal: AbortSignal };

/** One GET, as the service builds it. */
export interface HubRequest {
  /** The user or organization the request asks about, by name. */
  account?: string;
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

/** What the `HF_TOKEN` rules read from each repository a result names. */
export interface MaybePrivate {
  private?: boolean | undefined;
}

/** Turns an answer into a result. */
export interface AnswerReader<T> {
  /** A `ServiceUnavailable` this throws is retried, unless it carries `retryable: false`. */
  read: (answer: HubAnswer) => T;
  /**
   * Lists every repository a result names. Only a request read with this may carry `HF_TOKEN`, because a result that names a private repository has to be thrown away.
   */
  repositories?: (result: T) => readonly MaybePrivate[];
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
 * Turns a failed fetch into this server's own error, keeping the original as `cause` only: its message and headers are the Hub's, and the Hub's 401 text would read as an authentication failure. The names of inference providers are the one thing quoted from it. An abort and an error raised here pass through unchanged.
 */
function classifyFailure(req: HubRequest, error: unknown): unknown {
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
const isRefusal = (error: unknown): boolean =>
  error instanceof McpError && (error.data?.status === 401 || error.data?.status === 403);

/** Takes a 429 on another quota past a pacer, which closes its gate on any `RateLimited` it sees. */
class OtherQuotaError extends Error {}

/** Whether a failed fetch is a 429 whose `RateLimit` header names a quota, and not the one that paces `req`. */
function isOnOtherQuota(req: HubRequest, error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  const { data } = HttpFailureSchema.safeParse(error.data);
  if (data?.status !== 429) return false;
  const named = [...(data.headers.ratelimit ?? '').matchAll(/"([^"]+)"/g)].map(([, name]) => name);
  return named.length > 0 && !named.includes(QUOTA_NAMES[req.quota]);
}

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
  async request<T>(req: HubRequest, reader: AnswerReader<T>, scope: HubScope): Promise<T> {
    let pacer = this.#keylessPacers[req.quota];
    /** Whether the Hub refused this record with the token. A retry then repeats the keyless request alone. */
    let recordRefused = false;
    try {
      return await withRetry(
        async ({ signal }) => {
          const attempt = { ...withExtra(scope, { hubRequest: req.operation }), signal };
          const { read, repositories } = reader;
          const token = repositories && !recordRefused ? await this.#token.get(signal) : undefined;
          if (repositories && token !== undefined) {
            this.#tokenPacer ??= createHubPacer('hub-api-token', 120, 960);
            pacer = this.#tokenPacer;
            const answer = await this.#paced(req, pacer, signal, () =>
              this.#sendWithToken(req, { read, repositories }, attempt, token),
            );
            if (typeof answer === 'object') return answer.value;
            // A record can be refused to anyone, as a disabled one is, so its keyless repeat decides. A search names no repository, which leaves the token to blame.
            recordRefused = answer === 'refused' && req.target !== undefined;
            if (!recordRefused) this.#token.setAside();
          }
          pacer = this.#keylessPacers[req.quota];
          const value = await this.#paced(req, pacer, signal, async () =>
            read(await this.#fetch(req, attempt)),
          );
          if (recordRefused) this.#token.setAside();
          return value;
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
      // A 429 can come without a wait. The gate it closed then has one, and a gate still open leaves the shortest.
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

  /**
   * Runs one attempt on a pacer and classifies its failure there, so that a 429 closes the pacer's gate. A 429 on another quota says nothing about this one, and leaves the gate open.
   */
  async #paced<T>(
    req: HubRequest,
    pacer: Pacer,
    signal: AbortSignal,
    send: () => Promise<T>,
  ): Promise<T> {
    const attempt = async (): Promise<T> => {
      try {
        return await send();
      } catch (error) {
        const failure = classifyFailure(req, error);
        throw isOnOtherQuota(req, error)
          ? new OtherQuotaError('A 429 on another quota.', { cause: failure })
          : failure;
      }
    };
    try {
      return await pacer.run(attempt, { signal, maxWaitMs: MAX_WAIT_MS });
    } catch (error) {
      throw error instanceof OtherQuotaError ? error.cause : error;
    }
  }

  /**
   * The result, or why there is none to use: the Hub refused the request, or a repository in the answer is not marked public. The result is wrapped so that no `T` can read as one of those reasons.
   */
  async #sendWithToken<T>(
    req: HubRequest,
    { read, repositories }: Required<AnswerReader<T>>,
    scope: HubScope,
    token: string,
  ): Promise<{ value: T } | 'not_public' | 'refused'> {
    let answer: HubAnswer;
    try {
      answer = await this.#fetch(req, scope, token);
    } catch (error) {
      if (isRefusal(error)) return 'refused';
      throw error;
    }
    const value = read(answer);
    const allPublic = repositories(value).every((repo) => repo.private === false);
    return allPublic ? { value } : 'not_public';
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
