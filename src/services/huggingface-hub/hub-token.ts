/**
 * @fileoverview Decides whether `HF_TOKEN` may be sent. A token that can read any private repository would pass that access on to every caller, so only one created with no permissions is used, and any doubt leaves it unused.
 * @module services/huggingface-hub/hub-token
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { defaultIsTransient, logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { joinLoad } from './cache.js';
import { UnprivilegedTokenSchema } from './schemas.js';

/** How long an answer about the token holds. */
const VERDICT_TTL_MS = 60 * 60 * 1_000;
/** Wait after a check that got no answer. */
const FAILED_CHECK_WAIT_MS = 10 * 60 * 1_000;

/** What an HTTP header can carry. A runtime may quote any other value in the error it throws, which would put the token in a log. */
const HEADER_SAFE = /^[\x21-\x7E]+$/;

/** Whether a check ended without an answer about the token. A 501 and a redirect off the Hub count too, though neither is worth a retry. */
const gotNoAnswer = (error: unknown): boolean =>
  defaultIsTransient(error) ||
  (error instanceof McpError && error.code === JsonRpcErrorCode.ServiceUnavailable);

export class HubToken {
  #checking: Promise<void> | undefined;
  /** Epoch milliseconds. */
  #nextCheckAt = 0;
  readonly #readIdentity: (token: string) => Promise<unknown>;
  readonly #token: string | undefined;
  #usable = false;
  #warned = false;

  /**
   * @param token - The configured token; undefined when there is none.
   * @param readIdentity - Asks the Hub's `whoami-v2` who the token is, returning the parsed body.
   */
  constructor(token: string | undefined, readIdentity: (token: string) => Promise<unknown>) {
    this.#token = token;
    this.#readIdentity = readIdentity;
  }

  /** The token while it may be sent. Checks it first when no answer holds; concurrent callers share one check. */
  async get(signal: AbortSignal): Promise<string | undefined> {
    const token = this.#token;
    if (token === undefined) return;
    if (Date.now() >= this.#nextCheckAt) {
      await joinLoad(() => {
        this.#checking ??= this.#check(token).finally(() => {
          this.#checking = undefined;
        });
        return this.#checking;
      }, signal);
    }
    return this.#usable ? token : undefined;
  }

  /** Stops using the token until its next check, after an answer that showed private access. */
  setAside(): void {
    if (!this.#usable) return;
    this.#usable = false;
    logger.warning(
      'A request that carried HF_TOKEN was refused or named a repository not marked public. The token is unused until its next check.',
      requestContextService.createRequestContext({ operation: 'HubToken.setAside' }),
    );
  }

  async #check(token: string): Promise<void> {
    let identity: unknown;
    if (HEADER_SAFE.test(token)) {
      try {
        identity = await this.#readIdentity(token);
      } catch (error) {
        if (gotNoAnswer(error)) {
          this.#usable = false;
          this.#nextCheckAt = Date.now() + FAILED_CHECK_WAIT_MS;
          return;
        }
        // The Hub refused the token, which is an answer: it stays unused.
      }
    }
    this.#usable = UnprivilegedTokenSchema.safeParse(identity).success;
    this.#nextCheckAt = Date.now() + VERDICT_TTL_MS;
    if (!this.#usable) this.#warnOnce();
  }

  #warnOnce(): void {
    if (this.#warned) return;
    this.#warned = true;
    logger.warning(
      'HF_TOKEN is not used. This server accepts only a fine-grained Hugging Face token created with no permissions, since any other could expose private repositories. Requests go out without a token.',
      requestContextService.createRequestContext({ operation: 'HubToken.check' }),
    );
  }
}
