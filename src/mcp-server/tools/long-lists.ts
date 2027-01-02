/**
 * @fileoverview The lists of a repository that can hold hundreds of values: the languages of a model or dataset, the models and datasets a Space links, and the columns and class labels of a dataset configuration. A result shows the start of a long one with its length, and marks one that the Hub may have cut.
 * @module mcp-server/tools/long-lists
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  HUB_LINK_CAP,
  type LinkLimits,
  type RepoRecord,
} from '@/services/huggingface-hub/types.js';
import { joinNotices } from './notices.js';
import type { Fields } from './render.js';

/** Most values of a long list on a search row. */
export const ROW_LIST_ITEMS = 10;
/** Most values of a long list on a record, unless the call asks for all. */
export const RECORD_LIST_ITEMS = 50;

const LONG_LISTS = ['languages', 'models', 'datasets'] as const;
type LongList = (typeof LONG_LISTS)[number];

/** Lists inside `config_details` that {@link shortenConfigDetails} can cut. */
export type ConfigShortenedList = 'class_labels' | 'class_labels.names' | 'columns';

const nameList = new Intl.ListFormat('en', { type: 'conjunction' });

type Lists = { [List in LongList]?: string[] };
type ListCounts = { [List in LongList as `${List}_count`]?: number };
type ShortenedClassLabel = { column: string; names: string[]; names_count?: number | undefined };

/** Output field beside `languages`. */
export const languagesCountOutput = {
  languages_count: z
    .number()
    .optional()
    .describe('How many languages there are, when languages shows only the first of them.'),
} satisfies Record<string, z.ZodType>;

const countOutput = (list: LongList) =>
  z
    .number()
    .optional()
    .describe(
      `Length of the list the Hub gives, when ${list} shows only its start. With ${list}_may_be_cut there can be more.`,
    );
const mayBeCutOutput = (list: LongList) =>
  z
    .boolean()
    .optional()
    .describe(
      `True when the Hub gives ${HUB_LINK_CAP} linked ${list}, its limit, so the Space can link more. Absent otherwise.`,
    );
const declaredCountOutput = (list: LongList) =>
  z
    .number()
    .optional()
    .describe(
      `Different ${list} on the card, when it declares more than the Hub gives. They are in section 0 of hfhub_read_card.`,
    );

/** Output fields beside the `models` and `datasets` of a Space. */
export const linkLimitsOutput = {
  models_count: countOutput('models'),
  models_may_be_cut: mayBeCutOutput('models'),
  models_declared_count: declaredCountOutput('models'),
  datasets_count: countOutput('datasets'),
  datasets_may_be_cut: mayBeCutOutput('datasets'),
  datasets_declared_count: declaredCountOutput('datasets'),
} satisfies Record<string, z.ZodType>;

/** A copy of `item` in which each long list of more than `maxItems` values holds the first of them, with its length beside it. `item` itself is what the cache holds for every caller, so it is left as it is. */
export function shortenLists<Item extends Lists>(item: Item, maxItems: number): Item & ListCounts {
  const shortened: Lists & ListCounts = {};
  for (const name of LONG_LISTS) {
    const list = item[name];
    if (list === undefined || list.length <= maxItems) continue;
    shortened[name] = list.slice(0, maxItems);
    shortened[`${name}_count` as const] = list.length;
  }
  return { ...item, ...shortened };
}

/** A copy of `details` with long `columns`, `class_labels`, and per-label `names` lists shortened to `maxItems`, leaving cached configuration details intact. */
export function shortenConfigDetails<
  Details extends {
    class_labels: ShortenedClassLabel[];
    class_labels_count?: number | undefined;
    column_count?: number | undefined;
    columns: { name: string; type: string }[];
  },
>(
  details: Details,
  maxItems: number,
): {
  details: Omit<Details, 'class_labels' | 'class_labels_count'> & {
    class_labels: ShortenedClassLabel[];
    class_labels_count?: number | undefined;
  };
  shortened: ConfigShortenedList[];
} {
  const shortened: ConfigShortenedList[] = [];
  const columnsCut = details.columns.length > maxItems;
  if (columnsCut) shortened.push('columns');

  const labelsCut = details.class_labels.length > maxItems;
  if (labelsCut) shortened.push('class_labels');

  const keptLabels = labelsCut ? details.class_labels.slice(0, maxItems) : details.class_labels;
  let namesCut = false;
  const class_labels = keptLabels.map((entry) => {
    if (entry.names.length <= maxItems) return entry;
    namesCut = true;
    return {
      ...entry,
      names: entry.names.slice(0, maxItems),
      names_count: entry.names.length,
    };
  });
  if (namesCut) shortened.push('class_labels.names');

  if (shortened.length === 0) return { details, shortened };
  return {
    details: {
      ...details,
      ...(columnsCut && {
        column_count: details.columns.length,
        columns: details.columns.slice(0, maxItems),
      }),
      ...((labelsCut || namesCut) && { class_labels }),
      ...(labelsCut && { class_labels_count: details.class_labels.length }),
    },
    shortened,
  };
}

/** The tags of a record but those that repeat its `languages`: `language:xx`, and on a model the bare code, which is how the Hub tags one. A Space has no `languages`, so all its tags stay. */
export function tagsBesideLanguages({ languages = [], repo_type, tags }: RepoRecord): string[] {
  const repeated = new Set(languages.map((language) => `language:${language}`));
  if (repo_type === 'model') for (const language of languages) repeated.add(language);
  return tags.filter((tag) => !repeated.has(tag));
}

/** Says which lists of a record are shown in part, and which the Hub itself may have cut. */
export function longListsNotice(
  record: LinkLimits & ListCounts,
  extra: readonly string[] = [],
): string | undefined {
  const inPart = [...LONG_LISTS.filter((name) => record[`${name}_count`] !== undefined), ...extra];
  const cutFragment = (list: 'datasets' | 'models') => {
    const declared = record[`${list}_declared_count`];
    if (declared !== undefined) {
      return `The card declares ${declared} ${list} and the Hub gives only the first ${HUB_LINK_CAP}; the rest are in section 0 of hfhub_read_card.`;
    }
    return (
      record[`${list}_may_be_cut`] &&
      `The Hub gives at most ${HUB_LINK_CAP} linked ${list} of a Space, so this one can link more than ${list} shows, even with full_lists.`
    );
  };
  return joinNotices(
    inPart.length > 0 &&
      `${nameList.format(inPart)} ${inPart.length > 1 ? 'hold' : 'holds'} only the first ${RECORD_LIST_ITEMS} values here; set full_lists to true for all that the Hub gives.`,
    cutFragment('models'),
    cutFragment('datasets'),
  );
}

/** The languages of a row or record as fields. */
export const languageFields = (item: {
  languages?: readonly string[] | undefined;
  languages_count?: number | undefined;
}): Fields => ({ Languages: item.languages, 'Languages in all': item.languages_count });

/** The length of a list as text. That of a list the Hub may have cut is the least there can be. */
const total = (count: number | undefined, mayBeCut: boolean | undefined) =>
  count !== undefined && mayBeCut ? `at least ${count}` : count;

/** The links of a Space as fields. */
export const linkFields = (
  item: z.infer<z.ZodObject<typeof linkLimitsOutput>> & {
    datasets?: readonly string[] | undefined;
    models?: readonly string[] | undefined;
  },
): Fields => ({
  Models: item.models,
  'Models in all': total(item.models_count, item.models_may_be_cut),
  'Models on the card': item.models_declared_count,
  'Model list may be cut': item.models_may_be_cut,
  Datasets: item.datasets,
  'Datasets in all': total(item.datasets_count, item.datasets_may_be_cut),
  'Datasets on the card': item.datasets_declared_count,
  'Dataset list may be cut': item.datasets_may_be_cut,
});
