/**
 * @fileoverview The configurations, row counts, and columns of a dataset, which hfhub_get_repo reads from the Hub's dataset viewer on request: the output fields, which of the two reads a call gets, what the notice says about them, and how they are shown.
 * @module mcp-server/tools/dataset-structure
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type {
  ConfigurationDetails,
  DatasetSize,
  ViewerRefusal,
} from '@/services/huggingface-hub/dataset-viewer.js';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { isGated } from '@/services/huggingface-hub/normalize.js';
import type { RepoRecord, RepoType } from '@/services/huggingface-hub/types.js';
import { fold } from '@/services/huggingface-hub/vocabulary.js';
import { RECORD_LIST_ITEMS } from './long-lists.js';
import { joinNotices } from './notices.js';
import { readOptional } from './optional-read.js';
import { code, codeSpan, fieldLine } from './render.js';

/** Time for each of the two reads. They come after the record, which can take 30 seconds, and at worst after each other, so a call still ends within the 60 seconds that clients commonly wait. */
const VIEWER_BUDGET_MS = 10_000;

/** Output fields of a row count, wherever it stands. */
const rowsOutput = {
  row_count: z
    .number()
    .optional()
    .describe(
      'Rows the dataset viewer counted. While partial is true this can be a part of them. Absent when it counted none.',
    ),
  estimated_row_count: z
    .number()
    .optional()
    .describe(
      "The viewer's estimate of all rows, given only where it knows that it counted a part. An extrapolation, which can even fall below row_count.",
    ),
} satisfies Record<string, z.ZodType>;

const splitsOutput = z
  .array(
    z
      .object({ name: z.string().describe('Name of the split, such as train.'), ...rowsOutput })
      .describe('One split.'),
  )
  .describe('Its splits.');

/** Output fields that say how far the numbers beside them can be relied on. */
const sourceOutput = {
  revision: z
    .string()
    .optional()
    .describe(
      'Commit of the dataset that the viewer read. When it is not the commit of this record, the numbers can describe another version.',
    ),
  partial: z
    .boolean()
    .describe(
      'True when the viewer read only a part of the data, commonly the first 5 GB, so that a row_count can be too low. A count without an estimate beside it may then be whole or not.',
    ),
} satisfies Record<string, z.ZodType>;

/** Output fields of both reads. Each is present only when it was asked for and could be read. */
export const structureOutput = {
  dataset_structure: z
    .object({
      ...sourceOutput,
      ...rowsOutput,
      estimated_row_count: z
        .number()
        .optional()
        .describe(
          "The viewer's estimated row total, given only where it knows that it counted a part. Sums all counted configurations across pages, which can overlap. An extrapolation, which can even fall below row_count.",
        ),
      offset: z.number().describe('Requested zero-based position in each configuration list.'),
      next_offset: z
        .number()
        .optional()
        .describe('Pass as config_offset while any of the three lists has more entries.'),
      total_count: z
        .number()
        .describe('Configurations the viewer has counted. Failed and pending ones come on top.'),
      configurations: z
        .array(
          z
            .object({
              name: z.string().describe('Name of the configuration. Pass it as config.'),
              ...rowsOutput,
              column_count: z.number().optional().describe('Number of columns.'),
              splits: splitsOutput,
            })
            .describe('One configuration.'),
        )
        .describe('Configurations with their rows, up to config_limit.'),
      failed_count: z
        .number()
        .describe('Configurations the viewer could not process. Their rows are in no count here.'),
      failed: z
        .array(z.string())
        .describe('Names of those, up to config_limit. They exist, and their rows are unknown.'),
      pending_count: z
        .number()
        .describe('Configurations the viewer has yet to process, which no count includes either.'),
      pending: z.array(z.string()).describe('Names of those, up to config_limit.'),
    })
    .optional()
    .describe(
      "The dataset's configurations (subsets) and splits with their rows, from the Hub's dataset viewer, when dataset_structure was true and it could be read. row_count and estimated_row_count each sum all counted configurations across pages. Configurations can overlap.",
    ),
  config_details: z
    .object({
      name: z.string().describe('Name of the configuration.'),
      ...sourceOutput,
      ...rowsOutput,
      column_count: z.number().optional().describe('Number of columns.'),
      splits: splitsOutput,
      columns: z
        .array(
          z
            .object({
              name: z.string().describe('Name of the column.'),
              type: z
                .string()
                .describe(
                  'Its type, nested ones written out: string, list<int64>, struct<text: string, start: int32>, image, audio (16000 Hz), class label. A … stands for levels nested too deep to show.',
                ),
            })
            .describe('One column.'),
        )
        .describe(
          `Columns of the configuration, the first ${RECORD_LIST_ITEMS} unless full_lists is true.`,
        ),
      class_labels: z
        .array(
          z
            .object({
              column: z
                .string()
                .describe(
                  'The column, or the path to a field inside it, such as objects.category.',
                ),
              names: z
                .array(z.string())
                .describe(
                  `What its numbers mean, in order: the first name is 0, and the first ${RECORD_LIST_ITEMS} are shown unless full_lists is true. A -1 is no label.`,
                ),
              names_count: z
                .number()
                .optional()
                .describe('How many names there are, when names shows only the first of them.'),
            })
            .describe('One class label.'),
        )
        .describe(
          `Names behind the numbers of every column or field of type class label, the first ${RECORD_LIST_ITEMS} unless full_lists is true. Empty when there is none.`,
        ),
      class_labels_count: z
        .number()
        .optional()
        .describe(
          'How many class label columns or fields there are, when class_labels shows only the first of them.',
        ),
    })
    .optional()
    .describe(
      'Splits and columns of one configuration: the one that config names, or the only one the dataset has when dataset_structure is true.',
    ),
} satisfies Record<string, z.ZodType>;

type StructureFields = z.infer<z.ZodObject<typeof structureOutput>>;

/** The inputs of hfhub_get_repo that ask for a dataset's structure. */
interface StructureInput {
  config?: string | undefined;
  config_limit: number;
  config_offset: number;
  dataset_structure: boolean;
}

/** What the structure adds to a result. */
interface Structure {
  fields?: StructureFields;
  notice?: string | undefined;
}

/** What a read came to: a value, or the viewer's reason to give none. Neither, when it failed in a way that says nothing about the dataset. */
interface Outcome<T> {
  refusal?: ViewerRefusal;
  value?: T;
}

/** The reads of a call. One that was not asked for is absent. */
interface Reads {
  /** The configuration whose details were read. */
  config?: string;
  details?: Outcome<ConfigurationDetails>;
  size?: Outcome<DatasetSize>;
}

/** What the viewer says of a dataset or a configuration that it does not process. Its other codes have no phrase of their own. */
const UNSUPPORTED: ReadonlyMap<string, string> = new Map([
  [
    'ConfigNamesError',
    'it could not list the configurations, as is common for a dataset that loads with a Python script',
  ],
  ['DataFilesNotFoundError', 'it found no data files in a format it supports'],
  ['DatasetWithScriptNotSupportedError', 'the dataset loads with a Python script'],
  ['DatasetWithTooManyConfigsError', 'the dataset has more configurations than it supports'],
  ['EmptyDatasetError', 'it found the data, or one of the splits, empty'],
  ['NotSupportedDisabledViewerError', 'the author turned it off for this dataset'],
  ['NotSupportedTagNFAAError', 'it leaves out datasets tagged as not for all audiences'],
]);

/** Why a read gave nothing, as the end of a sentence about the viewer. Defaults to Markdown (`codeSpan`) for notices; pass `{ format: 'plain' }` for error messages that the framework escapes itself. */
export function causeOf(
  refusal: ViewerRefusal | undefined,
  { gated }: Pick<RepoRecord, 'gated'>,
  toolName = 'hfhub_get_repo',
  { format = 'markdown' }: { format?: 'markdown' | 'plain' } = {},
): string {
  switch (refusal?.why) {
    case undefined:
      return `the read failed. Call ${toolName} again in a minute to retry.`;
    case 'invalid_parameter':
      return 'it did not accept one of the request parameters.';
    case 'no_access':
      return isGated(gated)
        ? 'it refuses gated datasets.'
        : 'it says that this dataset is missing or not public.';
    case 'not_ready':
      return `it has yet to process the data. Call ${toolName} again in a few minutes.`;
    case 'renamed':
      return `it says that this dataset was just renamed. Call ${toolName} again in a few minutes.`;
    case 'unknown':
      return 'it holds nothing under that name.';
    case 'unsupported': {
      const phrase =
        UNSUPPORTED.get(refusal.code) ?? 'it does not support the data or failed to process it';
      const codeText = format === 'plain' ? refusal.code : codeSpan(refusal.code);
      return `${phrase} (${codeText}).`;
    }
  }
}

/** Says which reads gave nothing and why, once for each cause. */
function missingNotice(record: RepoRecord, { config, details, size }: Reads): string | undefined {
  const missing = [
    { part: 'row counts', read: size },
    { part: `columns of configuration ${codeSpan(config ?? '')}`, read: details },
  ].flatMap(({ part, read }) =>
    read && !read.value ? [{ part, cause: causeOf(read.refusal, record) }] : [],
  );
  return joinNotices(
    ...[...Map.groupBy(missing, ({ cause }) => cause)].map(
      ([cause, parts]) =>
        `The dataset viewer gave no ${parts.map(({ part }) => part).join(' and no ')}: ${cause}`,
    ),
  );
}

/** Every configuration the viewer names, whether or not it could process it. */
const namesOf = ({ configurations, failed, pending }: DatasetSize): string[] => [
  ...configurations.map(({ name }) => name),
  ...failed,
  ...pending,
];

/** Where to find the right name for one that the viewer holds nothing under. The viewer can also hold nothing because it could not list the names, and then the name says nothing. */
function nameHint({ config, details, size }: Reads): string | undefined {
  if (config === undefined || details?.refusal?.why !== 'unknown') return;
  const rule = 'A configuration name must match exactly, including case';
  if (!size) return `${rule}: set dataset_structure to true for the names the viewer has.`;
  if (!size.value || namesOf(size.value).includes(config)) return;
  const similar = namesOf(size.value).filter((name) => fold(name) === fold(config));
  return similar.length > 0
    ? `${rule}: the viewer has ${similar.map(codeSpan).join(', ')}.`
    : `${rule}: those the viewer has are in configurations, failed, and pending.`;
}

/** Says what the row counts leave out. */
function sizeNotice(size: DatasetSize): string | undefined {
  const { configurations, failed, partial, pending } = size;
  const unknown = [
    failed.length > 0 && `failed to process (${failed.length})`,
    pending.length > 0 && `has yet to process (${pending.length})`,
  ].filter(Boolean);
  return joinNotices(
    configurations.length > 1 &&
      "Configurations can overlap, so the sum can count a row more than once. Quote a named configuration's row count.",
    unknown.length > 0 &&
      `Rows are unknown for the configurations that the dataset viewer ${unknown.join(' or ')}${configurations.length > 0 ? ', and row_count leaves them out' : ''}.`,
    namesOf(size).length === 0 && 'The dataset viewer lists no configurations of this dataset.',
    partial &&
      (configurations.length > 1
        ? 'The dataset viewer read only a part of this dataset, so row counts can be too low. The aggregate estimated_row_count sums configuration estimates, which can overlap; a count without an estimate may be whole or not.'
        : 'The dataset viewer read only a part of this dataset, so row counts can be too low. estimated_row_count is its estimate of the whole; a count without one may be whole or not.'),
  );
}

/** Says that the viewer read another commit than the head of the main branch. */
function revisionNotice(
  { commit }: RepoRecord,
  reads: readonly ({ revision?: string } | undefined)[],
): string | undefined {
  const other = reads
    .map((read) => read?.revision)
    .find((revision) => revision !== undefined && revision !== commit);
  if (commit === undefined || other === undefined) return;
  return `The dataset viewer read commit ${codeSpan(other)} and this record is of ${codeSpan(commit)}, so its counts and columns can describe another version.`;
}

/** The same window in all three lists, until the longest runs out. */
function cutSize(
  { configurations, failed, pending, ...rest }: DatasetSize,
  { config_limit, config_offset: offset }: StructureInput,
) {
  const end = offset + config_limit;
  const kinds = [
    { count: configurations.length, noun: 'configurations' },
    { count: failed.length, noun: 'failed configurations' },
    { count: pending.length, noun: 'pending configurations' },
  ];
  const remaining = kinds
    .filter(({ count }) => count > end)
    .map(({ count, noun }) => `${count - end} of ${count} ${noun}`);
  return {
    fields: {
      ...rest,
      offset,
      ...(remaining.length > 0 && { next_offset: end }),
      total_count: configurations.length,
      configurations: configurations.slice(offset, end),
      failed_count: failed.length,
      failed: failed.slice(offset, end),
      pending_count: pending.length,
      pending: pending.slice(offset, end),
    },
    notice: joinNotices(
      remaining.length > 0 &&
        `${remaining.join(' and ')} remain. Set config_offset to ${end} for the next page.`,
      offset > 0 &&
        kinds.every(({ count }) => offset >= count) &&
        `config_offset ${offset} is outside all three configuration lists. Set config_offset to 0 to start again.`,
    ),
  };
}

/** Reads one part. A failure costs that part alone. */
async function ask<T extends object>(
  ctx: Context,
  read: (ctx: Context) => Promise<T | ViewerRefusal>,
): Promise<Outcome<T>> {
  const answer = await readOptional((signal) => read({ ...ctx, signal }), ctx.signal, {
    budgetMs: VIEWER_BUDGET_MS,
  });
  if (!answer) return {};
  return 'why' in answer ? { refusal: answer } : { value: answer };
}

/** Asks the viewer for what a call needs: the details of the configuration it names, or of the only one there is. */
async function readParts(
  { config, dataset_structure: isAsked }: StructureInput,
  id: string,
  ctx: Context,
): Promise<Reads> {
  const service = getHubService();
  const readSize = () => ask(ctx, (scope) => service.getDatasetSize(id, scope));
  const readDetails = (name: string) =>
    ask(ctx, (scope) => service.getConfigurationDetails(id, name, scope));

  if (config !== undefined) {
    const [details, size] = await Promise.all([
      readDetails(config),
      isAsked ? readSize() : undefined,
    ]);
    return { config, details, ...(size && { size }) };
  }
  const size = await readSize();
  const [only, ...others] = size.value ? namesOf(size.value) : [];
  // One that failed is asked for too, since the answer says why.
  return only === undefined || others.length > 0
    ? { size }
    : { config: only, details: await readDetails(only), size };
}

/** The notice for inputs that a model or a Space has no use for. */
function ignoredNotice({ config, dataset_structure: isAsked }: StructureInput): string | undefined {
  const ignored = [isAsked && 'dataset_structure', config !== undefined && 'config'].filter(
    Boolean,
  );
  if (ignored.length === 0) return;
  return ignored.length === 1
    ? `${ignored[0]} applies to datasets only, so it was ignored.`
    : `${ignored.join(' and ')} apply to datasets only, so they were ignored.`;
}

/**
 * Reads what a call asks of a dataset's structure. Sends nothing when it asks for none, and nothing for a model or a Space.
 *
 * @param record - The repository's own read, under way. The viewer takes only the current ID, which the record gives. Its failure is the caller's to report.
 */
export async function readStructure(
  input: StructureInput,
  type: RepoType,
  record: Promise<RepoRecord>,
  ctx: Context,
): Promise<Structure> {
  if (type !== 'dataset') return { notice: ignoredNotice(input) };
  if (!input.dataset_structure && input.config === undefined) return {};

  const repo = await record;
  const reads = await readParts(input, repo.repo_id, ctx);
  const details = reads.details?.value;
  const size = reads.size?.value;
  const cut = size && cutSize(size, input);
  const hint = nameHint(reads);
  // A name that is not among those the viewer lists is wrong, which leaves nothing to look up.
  const isMisnamed = hint !== undefined && size !== undefined;
  const isIncomplete =
    (reads.details && !details && !isMisnamed) ||
    (reads.size && (!size || size.failed.length + size.pending.length > 0));

  return {
    fields: {
      ...(cut && { dataset_structure: cut.fields }),
      ...(details && {
        config_details: {
          ...details,
          // The counts of the other read, where there are some, since only those come with an estimate.
          ...size?.configurations.find(({ name }) => name === details.name),
        },
      }),
    },
    notice: joinNotices(
      cut?.notice,
      size && sizeNotice(size),
      details?.partial &&
        !size &&
        'The dataset viewer read only a part of this configuration, so its row counts can be too low. Set dataset_structure to true for an estimate of the whole, where the viewer has one.',
      missingNotice(repo, reads),
      hint,
      revisionNotice(repo, [size, details]),
      isIncomplete &&
        repo.unlisted_card_keys.includes('dataset_info') &&
        'The author declares dataset_info in the card, which often has columns and row counts: read section 0 with hfhub_read_card. That section can be very long.',
    ),
  };
}

type Shown<Field extends keyof StructureFields> = NonNullable<StructureFields[Field]>;
type ShownSplit = Shown<'config_details'>['splits'][number];

const sourceFields = ({
  partial,
  revision,
}: Pick<Shown<'config_details'>, 'partial' | 'revision'>) => ({
  Partial: partial,
  'Read at commit': code(revision),
});

const rowFields = (rows: Omit<ShownSplit, 'name'>) => ({
  Rows: rows.row_count,
  'Estimated rows': rows.estimated_row_count,
});

/** A split and its rows in a few words, such as `train 1827033 (estimated 2149872)`. */
const splitText = ({ estimated_row_count: estimate, name, row_count }: ShownSplit): string =>
  [name, row_count, estimate === undefined ? undefined : `(estimated ${estimate})`]
    .filter((part) => part !== undefined)
    .join(' ');

const unlessEmpty = (names: readonly string[]) => (names.length > 0 ? names : undefined);

/** The lines of a dataset's configurations. */
export const structureLines = (structure: Shown<'dataset_structure'>): string[] => [
  fieldLine({
    [structure.total_count > 1 ? 'Sum of rows' : 'Rows']: structure.row_count,
    [structure.total_count > 1 ? 'Sum of estimated rows' : 'Estimated rows']:
      structure.estimated_row_count,
    ...sourceFields(structure),
    Configurations: structure.total_count,
    Failed: structure.failed_count,
    Pending: structure.pending_count,
    Offset: structure.offset,
    'Next offset': structure.next_offset,
  }),
  ...structure.configurations.map(
    (configuration) =>
      `- ${fieldLine({
        Configuration: configuration.name,
        ...rowFields(configuration),
        Columns: configuration.column_count,
        Splits: configuration.splits.map(splitText),
      })}`,
  ),
  fieldLine({ 'Failed configurations': unlessEmpty(structure.failed) }),
  fieldLine({ 'Pending configurations': unlessEmpty(structure.pending) }),
];

/** The lines of one configuration. */
export const configurationLines = (details: Shown<'config_details'>): string[] => [
  fieldLine({
    Configuration: details.name,
    ...rowFields(details),
    ...sourceFields(details),
    Columns: details.column_count,
    'Class labels in all': details.class_labels_count,
  }),
  ...details.splits.map((split) => `- ${fieldLine({ Split: split.name, ...rowFields(split) })}`),
  ...details.columns.map(({ name, type }) => `- ${fieldLine({ Column: name, Type: type })}`),
  ...details.class_labels.map(
    ({ column, names, names_count }) =>
      `- ${fieldLine({
        'Labels of': column,
        Names: names.map((name, index) => `${index}: ${name}`).join('; '),
        'Names in all': names_count,
      })}`,
  ),
];
