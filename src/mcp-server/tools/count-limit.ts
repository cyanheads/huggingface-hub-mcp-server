/**
 * @fileoverview The `limit` input of every list tool, and what happens to a value above the Hub's page maximum: it is served at the maximum with a notice, or refused when `HFHUB_CLAMP_LIMITS` is false.
 * @module mcp-server/tools/count-limit
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createCounter, logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { optionalNumber, wholeNumber } from './schema-helpers.js';

/** Most rows the Hub returns on one page of a search or a file listing. */
export const HUB_PAGE_CAP = 1_000;

/** A row count after its cap. */
export interface AppliedLimit {
  /** The count to request, and to use in a cache key. */
  applied: number;
  /** Present only when the cap lowered the count. */
  notice?: string;
}

/**
 * Builds a `limit` input. It advertises no maximum unless strict mode puts the cap in the schema.
 *
 * @param cap - Undefined for a list that has no cap.
 * @throws {McpError} `ConfigurationError` when the server's environment is malformed, since this reads the configuration while the tool modules load.
 */
export function countLimit(cap: number | undefined, defaultCount: number) {
  const count = wholeNumber(1);
  return optionalNumber(
    cap === undefined || getServerConfig().clampLimits
      ? count.default(defaultCount)
      : z.number().int().min(1).max(cap).default(defaultCount),
  );
}

/**
 * Whether strict mode refuses a count the schema let through, which happens when another input lowers the cap. The handler then fails with its own reason.
 */
export const refusesLimit = (requested: number, cap: number): boolean =>
  requested > cap && !getServerConfig().clampLimits;

const clampedLimits = createCounter(
  'hfhub.limit.clamped',
  'Calls whose limit was above the cap and was served at it.',
);
let clampLogged = false;

/** Lowers a count to its cap. Each lowered call is counted, and the first in a process is logged. */
export function applyCountLimit(requested: number, cap: number, tool: string): AppliedLimit {
  if (requested <= cap) return { applied: requested };
  clampedLimits.add(1, { tool });
  if (!clampLogged) {
    clampLogged = true;
    logger.notice(
      'A limit above its cap was served at the cap. Later ones are counted in hfhub.limit.clamped and not logged.',
      requestContextService.createRequestContext({
        operation: 'applyCountLimit',
        additionalContext: { tool, requested, cap },
      }),
    );
  }
  return {
    applied: cap,
    notice: `limit ${requested} is above the ${cap}-row maximum, so ${cap} was applied.`,
  };
}
