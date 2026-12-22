/**
 * @fileoverview Tests for the `limit` input and its cap: what the schema advertises in each mode, the cap and its notice, and the count and log record of a lowered limit.
 * @module tests/tools/count-limit.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** What the module recorded on each counter it created, by counter name. */
const counted = new Map<string, unknown[][]>();

/** Loads the module as a new process would. The configuration and the "logged once" flag last as long as the process. */
async function loadCountLimit(clampLimits?: string) {
  vi.resetModules();
  vi.stubEnv('HFHUB_CLAMP_LIMITS', clampLimits);
  // The counter hands its values to OpenTelemetry, which drops them when no exporter is set up.
  vi.doMock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>()),
    createCounter: (name: string) => {
      const calls: unknown[][] = [];
      counted.set(name, calls);
      return { add: (...args: unknown[]) => calls.push(args) };
    },
  }));
  return await import('@/mcp-server/tools/count-limit.js');
}

/** The schema as `tools/list` carries it. */
const advertised = (schema: z.ZodType): unknown =>
  JSON.parse(JSON.stringify(z.toJSONSchema(z.object({ limit: schema }), { io: 'input' })))
    .properties.limit;

beforeAll(() => {
  // The framework loads ./.env once per process. Loading it here keeps a developer's own file from refilling a variable a test clears.
  parseEnvConfig(z.object({}), {});
});

beforeEach(() => {
  counted.clear();
  vi.spyOn(logger, 'notice').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.doUnmock('@cyanheads/mcp-ts-core/utils');
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('countLimit', () => {
  it('advertises the default and a minimum of 1, and no maximum', async () => {
    const { countLimit } = await loadCountLimit();
    expect(advertised(countLimit(1_000, 25))).toEqual({ type: 'integer', minimum: 1, default: 25 });
  });

  it('keeps no maximum once a tool describes it', async () => {
    const { countLimit } = await loadCountLimit();
    expect(advertised(countLimit(1_000, 25).describe('Rows.'))).toEqual({
      type: 'integer',
      minimum: 1,
      default: 25,
      description: 'Rows.',
    });
  });

  it('reads a missing value as the default', async () => {
    const { countLimit } = await loadCountLimit();
    expect(countLimit(1_000, 10).parse(undefined)).toBe(10);
  });

  it('reads a blank as the default, and digits sent as text as a number', async () => {
    const { countLimit } = await loadCountLimit();
    expect(countLimit(1_000, 10).parse(' ')).toBe(10);
    expect(countLimit(1_000, 10).parse('30')).toBe(30);
  });

  it.each([1, 1_000, 1_001, 5_000_000])('lets %i through to be capped later', async (value) => {
    const { countLimit } = await loadCountLimit();
    expect(countLimit(1_000, 25).parse(value)).toBe(value);
  });

  it.each([0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, 'ten', '0', null])(
    'rejects %j',
    async (value) => {
      const { countLimit } = await loadCountLimit();
      expect(countLimit(1_000, 25).safeParse(value).success).toBe(false);
    },
  );

  it('advertises and enforces the cap in strict mode', async () => {
    const { countLimit } = await loadCountLimit('false');
    const limit = countLimit(1_000, 25);
    expect(advertised(limit)).toEqual({
      type: 'integer',
      minimum: 1,
      maximum: 1_000,
      default: 25,
    });
    expect(limit.parse(undefined)).toBe(25);
    expect(limit.parse(1_000)).toBe(1_000);
    expect(limit.safeParse(1_001).success).toBe(false);
    expect(limit.safeParse(0).success).toBe(false);
  });

  it.each([undefined, 'false'])(
    'has no maximum for a list without a cap (HFHUB_CLAMP_LIMITS: %s)',
    async (clampLimits) => {
      const { countLimit } = await loadCountLimit(clampLimits);
      const limit = countLimit(undefined, 25);
      expect(advertised(limit)).toEqual({ type: 'integer', minimum: 1, default: 25 });
      expect(limit.parse(100_000)).toBe(100_000);
    },
  );

  it('fails while a tool module loads when the flag is malformed', async () => {
    const { countLimit } = await loadCountLimit('maybe');
    expect(() => countLimit(1_000, 25)).toThrowError(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining('HFHUB_CLAMP_LIMITS'),
      }),
    );
  });

  it('caps a page at what the Hub returns', async () => {
    const { HUB_PAGE_CAP } = await loadCountLimit();
    expect(HUB_PAGE_CAP).toBe(1_000);
  });
});

describe('applyCountLimit', () => {
  it.each([1, 999, 1_000])('serves %i as asked, without a notice or a count', async (requested) => {
    const { applyCountLimit } = await loadCountLimit();
    expect(applyCountLimit(requested, 1_000, 'hfhub_search_models')).toStrictEqual({
      applied: requested,
    });
    expect(counted.get('hfhub.limit.clamped')).toEqual([]);
    expect(logger.notice).not.toHaveBeenCalled();
  });

  it.each([
    [1_001, 1_000, 'limit 1001 is above the 1000-row maximum, so 1000 was applied.'],
    [5_000, 1_000, 'limit 5000 is above the 1000-row maximum, so 1000 was applied.'],
    [101, 100, 'limit 101 is above the 100-row maximum, so 100 was applied.'],
  ])('serves %i at a cap of %i and names both', async (requested, cap, notice) => {
    const { applyCountLimit } = await loadCountLimit();
    expect(applyCountLimit(requested, cap, 'hfhub_list_files')).toStrictEqual({
      applied: cap,
      notice,
    });
  });

  it('counts every lowered call under its tool, and logs only the first', async () => {
    const { applyCountLimit } = await loadCountLimit();
    applyCountLimit(2_000, 1_000, 'hfhub_search_models');
    applyCountLimit(10, 1_000, 'hfhub_search_models');
    applyCountLimit(3_000, 1_000, 'hfhub_search_models');
    applyCountLimit(4_000, 1_000, 'hfhub_search_spaces');

    expect([...counted]).toEqual([
      [
        'hfhub.limit.clamped',
        [
          [1, { tool: 'hfhub_search_models' }],
          [1, { tool: 'hfhub_search_models' }],
          [1, { tool: 'hfhub_search_spaces' }],
        ],
      ],
    ]);
    expect(logger.notice).toHaveBeenCalledTimes(1);
  });
});

describe('refusesLimit', () => {
  it.each([
    [undefined, 101, false],
    [undefined, 100, false],
    ['false', 101, true],
    ['false', 100, false],
  ])(
    'with HFHUB_CLAMP_LIMITS %s, a limit of %i against a cap of 100 gives %s',
    async (clampLimits, requested, refused) => {
      const { refusesLimit } = await loadCountLimit(clampLimits);
      expect(refusesLimit(requested, 100)).toBe(refused);
    },
  );
});
