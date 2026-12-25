/**
 * @fileoverview What the hardware of a Space offers and costs to run, which hfhub_get_repo adds to every Space that is not static: the output fields, the read of the Hub's hardware list, what the notice says about it, and how it is shown.
 * @module mcp-server/tools/space-hardware
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import type { RepoRecord } from '@/services/huggingface-hub/types.js';
import { joinNotices } from './notices.js';
import { readOptional } from './optional-read.js';
import { fieldLine } from './render.js';

/** Time for the hardware list. Shorter than for a read that was asked for, since here the caller only waits longer for a record. The load goes on without the caller, so the next one finds the list. */
const HARDWARE_BUDGET_MS = 2_000;

/** Output fields that say what a Space costs to run. */
export const hardwareOutput = {
  hardware_details: z
    .object({
      label: z
        .string()
        .optional()
        .describe(
          "The Hub's label. It names the accelerator and, where there are several, how many, as in 4x Nvidia L4.",
        ),
      cpu: z.string().optional().describe('Processors, such as 4 vCPU.'),
      memory: z.string().optional().describe('Main memory, such as 15 GB.'),
      accelerator_memory: z
        .string()
        .optional()
        .describe(
          'Memory of all its accelerators together, such as 96 GB. Absent on CPU hardware, and on ZeroGPU (zero-a10g), for which the Hub gives none.',
        ),
      usd_per_minute: z
        .number()
        .optional()
        .describe(
          'Price of one replica in US dollars per minute, charged only while the Space is starting or running. It covers running time alone, so 0 does not make a copy free: creating a Gradio or Docker Space takes a paid plan, except for a few ZeroGPU Spaces that an account can host. Absent when the Hub prices it in another way.',
        ),
    })
    .optional()
    .describe(
      "What the hardware the Space is set to run on offers and costs, from the Hub's public list. Absent when the list does not have that hardware or could not be read, and notice says which. Static Spaces use no hardware.",
    ),
  sleep_after_seconds: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Seconds without a visitor after which the Space goes to sleep, which ends the charge. null when it never sleeps by itself, so that paid hardware is charged until someone stops it. Absent when the Hub does not say. On free cpu-basic hardware the Hub's documentation has a Space sleep after 48 hours, whatever is set here.",
    ),
  replicas_requested: z
    .union([z.number().describe('That many.'), z.literal('auto')])
    .optional()
    .describe(
      'Replicas the Space is set to run, each charged separately: a number, or auto where no number is fixed.',
    ),
} satisfies Record<string, z.ZodType>;

type HardwareFields = z.infer<z.ZodObject<typeof hardwareOutput>>;

/** What the hardware list adds to a record. */
interface Hardware {
  fields?: Pick<HardwareFields, 'hardware_details'>;
  notice?: string | undefined;
}

/** What to say of free hardware whose record gives no sleep time, since the Hub's documentation has it sleep all the same. */
const sleepNotice = ({ hardware, sleep_after_seconds }: RepoRecord) =>
  hardware === 'cpu-basic' &&
  sleep_after_seconds === null &&
  "This Space has no sleep time set, but the Hub's documentation has a Space on free cpu-basic hardware sleep after 48 hours without a visitor.";

/** Looks up one tier in the Hub's hardware list. */
async function readTier(tier: string, ctx: Context): Promise<Hardware> {
  const list = await readOptional(
    (signal) => getHubService().getSpaceHardware(signal),
    ctx.signal,
    { budgetMs: HARDWARE_BUDGET_MS },
  );
  if (!list) {
    return {
      notice:
        "The Hub's list of Space hardware could not be read, so hardware_details is missing. Call hfhub_get_repo again in a minute to retry.",
    };
  }
  const details = list.value.get(tier);
  if (!details) {
    return {
      notice:
        "The Hub's public list of Space hardware does not have the hardware of this Space, so its specifications and price are unknown here.",
    };
  }
  return {
    fields: { hardware_details: details },
    ...(list.isStale && {
      notice: `The Hub's list of Space hardware could not be refreshed: hardware_details is as of ${new Date(list.fetchedAt).toISOString()}, and the price may have changed.`,
    }),
  };
}

/**
 * Looks up the hardware of a Space. Sends nothing for another repository, or for a static Space, which the Hub can still give a hardware tier.
 *
 * @param record - The repository's own read, under way. Its failure is the caller's to report.
 */
export async function readHardware(record: Promise<RepoRecord>, ctx: Context): Promise<Hardware> {
  const repo = await record;
  if (repo.hardware === undefined || repo.sdk === 'static') return {};
  const tier = await readTier(repo.hardware, ctx);
  return { ...tier, notice: joinNotices(tier.notice, sleepNotice(repo)) };
}

/** The line that shows these fields. Empty when there are none. */
export const hardwareLine = ({
  hardware_details: details,
  replicas_requested,
  sleep_after_seconds,
}: HardwareFields): string =>
  fieldLine({
    'Hardware label': details?.label,
    CPU: details?.cpu,
    Memory: details?.memory,
    'Accelerator memory': details?.accelerator_memory,
    'USD per minute': details?.usd_per_minute,
    'Sleeps after (seconds)': sleep_after_seconds === null ? 'never' : sleep_after_seconds,
    'Replicas requested': replicas_requested,
  });
