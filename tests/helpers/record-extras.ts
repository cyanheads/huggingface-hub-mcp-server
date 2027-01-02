/**
 * @fileoverview What `content[]` must show for the hardware of a Space and the structure of a dataset, and a reader of what it does show.
 * @module tests/helpers/record-extras
 */

import type { z } from '@cyanheads/mcp-ts-core';
import type { structureOutput } from '@/mcp-server/tools/dataset-structure.js';
import type { hardwareOutput } from '@/mcp-server/tools/space-hardware.js';
import type { ShownScores } from './evaluation-content.js';
import { type MarkdownLine, type ShownFields, shownAs } from './tool-harness.js';

type Extras = z.infer<z.ZodObject<typeof hardwareOutput>> &
  z.infer<z.ZodObject<typeof structureOutput>>;

const ROWS = { row_count: 'Rows', estimated_row_count: 'Estimated rows' };
const SOURCE = { ...ROWS, partial: 'Partial', revision: 'Read at commit' };
const HARDWARE = {
  label: 'Hardware label',
  cpu: 'CPU',
  memory: 'Memory',
  accelerator_memory: 'Accelerator memory',
  usd_per_minute: 'USD per minute',
  sleep_after_seconds: 'Sleeps after (seconds)',
  replicas_requested: 'Replicas requested',
};
const STRUCTURE = {
  ...SOURCE,
  offset: 'Offset',
  next_offset: 'Next offset',
  total_count: 'Configurations',
  failed_count: 'Failed',
  pending_count: 'Pending',
  failed: 'Failed configurations',
  pending: 'Pending configurations',
};
const CONFIGURATION = {
  ...SOURCE,
  name: 'Configuration',
  column_count: 'Columns',
  class_labels_count: 'Class labels in all',
  splits: 'Splits',
};
const HEADINGS = ['Hardware and billing', 'Dataset structure', 'Configuration details'];

/** The groups that a result must have in `content[]` for its extras, by heading. */
export function shownExtras(data: Extras): Record<string, ShownScores> {
  const {
    config_details,
    dataset_structure,
    hardware_details,
    replicas_requested,
    sleep_after_seconds,
  } = data;
  const groups: Record<string, ShownScores> = {};
  const costs = {
    ...hardware_details,
    ...(sleep_after_seconds !== undefined && {
      sleep_after_seconds: sleep_after_seconds ?? 'never',
    }),
    ...(replicas_requested !== undefined && { replicas_requested }),
  };
  if (Object.keys(costs).length > 0) {
    groups['Hardware and billing'] = { fields: shownAs(costs, HARDWARE), rows: [] };
  }
  if (dataset_structure) {
    const { configurations, failed, pending, ...fields } = dataset_structure;
    groups['Dataset structure'] = {
      fields: shownAs(
        { ...fields, ...(failed.length > 0 && { failed }), ...(pending.length > 0 && { pending }) },
        fields.total_count > 1
          ? {
              ...STRUCTURE,
              row_count: 'Sum of rows',
              estimated_row_count: 'Sum of estimated rows',
            }
          : STRUCTURE,
      ),
      rows: configurations.map(({ splits, ...configuration }) =>
        shownAs(
          {
            ...configuration,
            splits: splits.map(
              ({ estimated_row_count: estimate, name, row_count }) =>
                `${name} ${row_count}${estimate === undefined ? '' : ` (estimated ${estimate})`}`,
            ),
          },
          CONFIGURATION,
        ),
      ),
    };
  }
  if (config_details) {
    const { class_labels, columns, splits, ...fields } = config_details;
    groups['Configuration details'] = {
      fields: shownAs(fields, CONFIGURATION),
      rows: [
        ...splits.map((split) => shownAs(split, { ...ROWS, name: 'Split' })),
        ...columns.map((column) => shownAs(column, { name: 'Column', type: 'Type' })),
        ...class_labels.map(({ column, names, names_count }) =>
          shownAs(
            {
              column,
              names: names.map((name, index) => `${index}: ${name}`).join('; '),
              ...(names_count !== undefined && { names_count }),
            },
            { column: 'Labels of', names: 'Names', names_count: 'Names in all' },
          ),
        ),
      ],
    };
  }
  return groups;
}

/** Takes the groups of extras out of the lines of a `content[]`. */
export function takeExtras(lines: readonly MarkdownLine[]): {
  extras: Record<string, ShownScores>;
  rest: MarkdownLine[];
} {
  const rest: MarkdownLine[] = [];
  const extras: Record<string, { fields: ShownFields; rows: ShownFields[] }> = {};
  let current: ShownScores | undefined;
  for (const line of lines) {
    if (line.kind === 'heading') {
      current = HEADINGS.includes(line.text) ? { fields: {}, rows: [] } : undefined;
      if (current) {
        extras[line.text] = current;
        continue;
      }
    }
    if (!current) rest.push(line);
    else if (line.kind === 'item') current.rows.push(line.fields);
    else Object.assign(current.fields, line.fields);
  }
  return { extras, rest };
}
