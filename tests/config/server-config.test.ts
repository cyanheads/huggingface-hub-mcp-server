/**
 * @fileoverview Tests for the server configuration: blank values, the clamp flag's strict parsing, and the error a malformed value raises.
 * @module tests/config/server-config.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The module keeps the first configuration it parses, so each test loads a fresh copy. */
async function freshGetServerConfig() {
  vi.resetModules();
  const { getServerConfig } = await import('@/config/server-config.js');
  return getServerConfig;
}

const readConfig = async () => (await freshGetServerConfig())();

function thrownBy(run: () => unknown): McpError {
  try {
    run();
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error('Expected a throw.');
}

beforeAll(() => {
  // The framework loads ./.env once per process. Loading it here keeps a developer's own file from refilling a variable a test clears.
  parseEnvConfig(z.object({}), {});
});

beforeEach(() => {
  vi.stubEnv('HF_TOKEN', undefined);
  vi.stubEnv('HFHUB_CLAMP_LIMITS', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('HF_TOKEN', () => {
  it('is unset by default', async () => {
    expect((await readConfig()).hfToken).toBeUndefined();
  });

  it('is read from the environment', async () => {
    vi.stubEnv('HF_TOKEN', 'hf_exampletoken');
    expect((await readConfig()).hfToken).toBe('hf_exampletoken');
  });

  it.each([
    ['an empty string', ''],
    ['spaces', '   '],
    ['a tab and a line break', '\t\n'],
    ['a placeholder no host filled in', '$'.concat('{user_config.hf_token}')],
  ])('reads %s as unset', async (_case, value) => {
    vi.stubEnv('HF_TOKEN', value);
    expect((await readConfig()).hfToken).toBeUndefined();
  });
});

describe('HFHUB_CLAMP_LIMITS', () => {
  it('is on by default', async () => {
    expect((await readConfig()).clampLimits).toBe(true);
  });

  it.each(['false', 'FALSE', '0', 'no', 'off'])('is turned off by %j', async (value) => {
    vi.stubEnv('HFHUB_CLAMP_LIMITS', value);
    expect((await readConfig()).clampLimits).toBe(false);
  });

  it.each(['true', 'True', '1', 'yes', 'on'])('is turned on by %j', async (value) => {
    vi.stubEnv('HFHUB_CLAMP_LIMITS', value);
    expect((await readConfig()).clampLimits).toBe(true);
  });

  it.each(['', '  '])('falls back to on for the blank value %j', async (value) => {
    vi.stubEnv('HFHUB_CLAMP_LIMITS', value);
    expect((await readConfig()).clampLimits).toBe(true);
  });

  it.each(['maybe', '2', 'nope'])('refuses %j and names the variable', async (value) => {
    vi.stubEnv('HFHUB_CLAMP_LIMITS', value);
    const error = thrownBy(await freshGetServerConfig());
    expect(error.code).toBe(JsonRpcErrorCode.ConfigurationError);
    expect(error.message).toContain('HFHUB_CLAMP_LIMITS');
  });

  it('keeps the token out of the error a malformed flag raises', async () => {
    vi.stubEnv('HF_TOKEN', 'hf_exampletoken');
    vi.stubEnv('HFHUB_CLAMP_LIMITS', 'maybe');
    const error = thrownBy(await freshGetServerConfig());
    expect(error.message + JSON.stringify(error.data)).not.toContain('hf_exampletoken');
  });
});

describe('getServerConfig', () => {
  it('parses on the first call, not on import', async () => {
    vi.stubEnv('HFHUB_CLAMP_LIMITS', 'maybe');
    const getServerConfig = await freshGetServerConfig();
    vi.stubEnv('HFHUB_CLAMP_LIMITS', 'false');
    expect(getServerConfig().clampLimits).toBe(false);
  });

  it('keeps the first configuration it parsed', async () => {
    vi.stubEnv('HF_TOKEN', 'hf_first');
    const getServerConfig = await freshGetServerConfig();
    getServerConfig();
    vi.stubEnv('HF_TOKEN', 'hf_second');
    expect(getServerConfig().hfToken).toBe('hf_first');
  });
});
