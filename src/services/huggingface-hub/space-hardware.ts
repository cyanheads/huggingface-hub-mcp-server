/**
 * @fileoverview The hardware a Space can run on, which the Hub publishes as one list for everyone. Holds the response schema, the domain type, and what turns one into the other.
 * @module services/huggingface-hub/space-hardware
 */

import { z } from '@cyanheads/mcp-ts-core';
import { dropUndefined } from './normalize.js';
import { maybe } from './schemas.js';

/** `accelerator` also has a `model` and a `quantity`, left unread because they are wrong for some tiers: the L40S ones say L4, and `l4x4` says 1. */
export const HardwareListSchema = z.array(
  z.object({
    name: z.string(),
    prettyName: maybe(z.string()),
    cpu: maybe(z.string()),
    ram: maybe(z.string()),
    accelerator: maybe(z.object({ vram: maybe(z.string()) })),
    unitCostUSD: maybe(z.number()),
    unitLabel: maybe(z.string()),
  }),
);
export type HubHardwareList = z.infer<typeof HardwareListSchema>;

/** One tier. Sizes are text, as the Hub writes them. */
export interface SpaceHardware {
  /** All accelerators of the tier together. */
  accelerator_memory?: string;
  cpu?: string;
  /** Names the accelerator and, where there are several, how many. */
  label?: string;
  memory?: string;
  usd_per_minute?: number;
}

/** What the Hub gives, unless it is the `-` it writes for a value it has none of. */
const given = (text: string | undefined): string | undefined =>
  text?.trim() === '-' ? undefined : text?.trim() || undefined;

/** Tiers by the name a Space's record requests them under. */
export const toHardwareByName = (tiers: HubHardwareList): ReadonlyMap<string, SpaceHardware> =>
  new Map(
    tiers.map((tier) => [
      tier.name,
      dropUndefined({
        label: given(tier.prettyName),
        cpu: given(tier.cpu),
        memory: given(tier.ram),
        accelerator_memory: given(tier.accelerator?.vram),
        usd_per_minute: tier.unitLabel === 'minute' ? tier.unitCostUSD : undefined,
      }),
    ]),
  );
