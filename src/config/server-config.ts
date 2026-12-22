/**
 * @fileoverview Server-specific configuration, parsed lazily from the environment.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  hfToken: z
    .string()
    .trim()
    .optional()
    .describe(
      'Hugging Face access token that raises the request quota for searches and record reads. Used only when it is a fine-grained token with no permissions.',
    ),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      'Serve a limit above its cap at the cap. Set to false to reject it at input validation.',
    ),
});

/** Parsed server configuration. */
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let config: ServerConfig | undefined;

/**
 * The server configuration, parsed on first use. A blank or unsubstituted `${…}` value reads as unset.
 *
 * @throws {McpError} `ConfigurationError` naming the variable when a value is malformed. The tool modules call this while they load, so the process then stops before the framework's startup banner.
 */
export function getServerConfig(): ServerConfig {
  config ??= parseEnvConfig(ServerConfigSchema, {
    hfToken: 'HF_TOKEN',
    clampLimits: 'HFHUB_CLAMP_LIMITS',
  });
  return config;
}
