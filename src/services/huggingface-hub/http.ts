/**
 * @fileoverview The only call site for the two hosts this server reads, huggingface.co and its dataset viewer: builds every URL, paces and retries requests, and decides which ones carry `HF_TOKEN`. None to the viewer ever does.
 * @module services/huggingface-hub/http
 */

import type { z } from '@cyanheads/mcp-ts-core';
import {
  internalError,
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  serviceUnavailable,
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
import {
  classifyFailure,
  isOnOtherQuota,
  isRefusal,
  REDIRECT_STATUSES,
  redirectTarget,
} from './http-failures.js';
import { HubToken } from './hub-token.js';
import type { RepoRef } from './types.js';

const HUB_ORIGIN = 'https://huggingface.co';
const VIEWER_ORIGIN = 'https://datasets-server.huggingface.co';
const ATTEMPT_TIMEOUT_MS = 15_000;
const TOTAL_TIMEOUT_MS = 30_000;
/** Longest wait for a slot, and longest `Retry-After` that is waited out. */
const MAX_WAIT_MS = 10_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** A renamed repository takes one. */
const MAX_REDIRECTS = 5;

/** What a request is counted against. The Hub counts cards and files as `files` and everything else as `api`. `viewer` is the dataset viewer, another host, which states no quota. */
export type Quota = 'api' | 'files' | 'viewer';

/** Where the requests of a quota go, and what they ask for. */
const CHANNELS: Readonly<Record<Quota, { accept: string; origin: string }>> = {
  api: { accept: 'application/json', origin: HUB_ORIGIN },
  files: { accept: 'text/plain', origin: HUB_ORIGIN },
  viewer: { accept: 'application/json', origin: VIEWER_ORIGIN },
};

/** Statuses that are answers and not faults, which keeps them out of the error log. The viewer reports a dataset it cannot process as a 5xx. */
const EXPECTED_STATUSES = [...REDIRECT_STATUSES, 400, 401, 403, 404, 429];
const EXPECTED_OF_VIEWER = [...EXPECTED_STATUSES, 422, 500, 501, 503];

/** Whom a request is for: its log bindings, and the signal that withdraws it. A handler's `ctx` is one. */
export type HubScope = RequestContext & { readonly signal: AbortSignal };

/** One GET, as the service builds it. Its `quota` decides the host. */
export interface HubRequest {
  /** The user or organization the request asks about, by name. */
  account?: string;
  /** Names the request in errors and logs, such as `model search`. */
  operation: string;
  query?: readonly (readonly [name: string, value: string])[];
  quota: Quota;
  /** Path segments, unencoded. */
  segments: readonly string[];
  /** The repository the request addresses. Absent on searches, on lists the Hub publishes, and on requests to the viewer. */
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
   * Lists every repository a result names. Only a request to the Hub that is read with this may carry `HF_TOKEN`, because a result that names a private repository has to be thrown away.
   */
  repositories?: (result: T) => readonly MaybePrivate[];
}

function buildUrl(
  origin: string,
  segments: readonly string[],
  query: HubRequest['query'] = [],
): URL {
  const path = `/${segments.map(encodeURIComponent).join('/')}`;
  const url = new URL(origin + path);
  if (url.origin !== origin || url.pathname !== path) {
    throw internalError('A Hugging Face address did not survive URL parsing.');
  }
  for (const [name, value] of query) url.searchParams.append(name, value);
  return url;
}

/**
 * Builds a Hub URL with each segment encoded on its own, so a revision's `/` becomes `%2F`.
 *
 * @throws {McpError} `InternalError` when parsing changes the path, as it does for a `..` segment, which encoding leaves alone.
 */
export const buildHubUrl = (segments: readonly string[], query?: HubRequest['query']): URL =>
  buildUrl(HUB_ORIGIN, segments, query);

/** The address a request is sent to, on the host its quota belongs to. Throws as {@link buildHubUrl} does. */
export const requestUrl = ({ query, quota, segments }: HubRequest): URL =>
  buildUrl(CHANNELS[quota].origin, segments, query);

/** Takes a 429 on another quota past a pacer, which closes its gate on any `RateLimited` it sees. */
class OtherQuotaError extends Error {}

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
    // The viewer states no quota, so it is asked no faster than the Hub allows.
    viewer: createHubPacer('dataset-viewer', 60, 480),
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
          const { read } = reader;
          const repositories = req.quota === 'viewer' ? undefined : reader.repositories;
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
    for (const pacer of Object.values(this.#keylessPacers)) pacer.dispose();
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
        const failure = classifyFailure(req, error, ATTEMPT_TIMEOUT_MS);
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

  /**
   * One attempt, redirects within its host included. Its errors are the fetch helper's own and may quote that host.
   *
   * @param token - Sent to huggingface.co alone, whatever host the request is for.
   */
  async #fetch(req: HubRequest, scope: HubScope, token?: string): Promise<HubAnswer> {
    let url = requestUrl(req);
    const init: FetchWithTimeoutOptions = {
      headers: {
        Accept: CHANNELS[req.quota].accept,
        'User-Agent': this.#userAgent,
        // A redirect stays on the host of `url`, so this holds for every hop.
        ...(token !== undefined &&
          url.origin === HUB_ORIGIN && { Authorization: `Bearer ${token}` }),
      },
      redirect: 'manual',
      signal: scope.signal,
      expectedStatuses: req.quota === 'viewer' ? EXPECTED_OF_VIEWER : EXPECTED_STATUSES,
      errorHeaders: ['location', 'x-error-code', 'x-error-message', 'ratelimit'],
    };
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
