/**
 * @fileoverview The `notice` of the list tools and the enrichment block the three searches share. A notice is Markdown, so text from a caller or the Hub is escaped inside it.
 * @module mcp-server/tools/notices
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import {
  HUB_LINK_CAP,
  type NameCheck,
  type RepoType,
  type ResolvedFilter,
  type SearchPage,
  type SpaceRow,
  type SpaceSdk,
} from '@/services/huggingface-hub/types.js';
import { codeSpan } from './render.js';

/** Notice for a page after the first that holds no rows. */
export const EMPTY_PAGE_NOTICE = 'This page is empty: the previous page was the last.';

/** Joins the fragments that apply, in order. Undefined when none does, and then the handler writes no notice. */
export const joinNotices = (
  ...fragments: readonly (string | false | undefined)[]
): string | undefined => fragments.filter(Boolean).join(' ') || undefined;

/** Enrichment fields of a search. */
export const searchEnrichment = {
  appliedSort: z.string().describe('Sort order used, always descending.'),
  appliedFilters: z
    .array(z.string())
    .describe(
      'Every filter as it was sent, as name=value. Shows how each input was read: a language name as its code, a former base_model as the current ID, pasted dashes and quotes as plain text. Empty when unfiltered.',
    ),
  notice: z
    .string()
    .optional()
    .describe(
      'A lowered limit, how a language was read, that rows can be a part of the answer, or why nothing matched and what to try, with the right spelling of an account or ID when the Hub has another.',
    ),
} satisfies Record<string, z.ZodType>;

/** How {@link searchEnrichment} is shown in `content[]`. */
export const searchTrailer = {
  appliedSort: { label: 'Sorted by' },
  appliedFilters: {
    render: (filters: string[]): string =>
      `**Filters:** ${filters.length > 0 ? filters.map(codeSpan).join(', ') : 'none'}`,
  },
};

type FilterValue = boolean | number | readonly string[] | string | undefined;

/** The filters a search sent, as `name=value` under each input's own name. A list gives one entry per value. */
export const listFilters = (filters: Readonly<Record<string, FilterValue>>): string[] =>
  Object.entries(filters).flatMap(([name, value]) => {
    if (value === undefined) return [];
    return typeof value === 'object'
      ? value.map((item) => `${name}=${item}`)
      : [`${name}=${value}`];
  });

/** The lookup call that lists a filter's values. */
const lookupOf = ({ kind, repoType }: ResolvedFilter): string =>
  `hfhub_lookup_vocabulary (repo_type: ${repoType}, kind: ${kind})`;

/** The Hub matches the SDK tag even when a Space is configured for another SDK. */
export function sdkNotice(
  tag: SpaceSdk | undefined,
  rows: readonly Pick<SpaceRow, 'sdk'>[],
): string | undefined {
  if (!tag) return;
  const count = rows.filter(({ sdk }) => sdk !== undefined && sdk !== tag).length;
  if (!count) return;
  return `${count} of ${rows.length} ${rows.length === 1 ? 'Space' : 'Spaces'} here ${count === 1 ? 'carries' : 'carry'} the ${tag} tag but ${count === 1 ? 'is' : 'are'} built with another SDK. Check sdk on each row.`;
}

/** Says how a language name was read when several codes carry it. */
function languageFragment({
  givenCode,
  input,
  otherCodes,
  value,
}: ResolvedFilter): string | undefined {
  if (givenCode !== undefined || otherCodes.length === 0) return;
  const others = otherCodes.map(escapeMarkdownInline).join(', ');
  return `Language "${escapeMarkdownInline(input)}" was read as ${escapeMarkdownInline(value)}; ${others} ${otherCodes.length > 1 ? 'are' : 'is'} also in use.`;
}

/** Says that a language has, or may have, another code than the one given: authors rarely tag both, so either finds a part that looks complete. */
function languageCodeFragment(filter: ResolvedFilter): string | undefined {
  const { givenCode, otherCodes } = filter;
  if (givenCode === undefined) return;
  const code = escapeMarkdownInline(filter.value);
  if (otherCodes.length > 0) {
    const others = otherCodes.map(escapeMarkdownInline).join(', ');
    return `Language ${code} is also tagged ${others}, so search ${otherCodes.length > 1 ? 'those codes' : 'that code'} too for a complete list.`;
  }
  if (givenCode === 'named') return;
  return `The Hub lists ${code} without a language name, so authors may use another code. Look the language up by its English name with ${lookupOf(filter)}.`;
}

/** Says that a value is not listed and where to look it up: it may be why nothing matched, or why the rows are few. */
function unlistedFragment(filter: ResolvedFilter, hasRows: boolean): string | undefined {
  if (filter.status !== 'unlisted') return;
  if (!hasRows && filter.allValues && filter.allValues.length > 0) {
    const values = filter.allValues.map(escapeMarkdownInline).join(', ');
    return `"${escapeMarkdownInline(filter.value)}" is not in the Hub's ${filter.kind} list, which has ${values}.`;
  }
  const similar = filter.suggestions.map(escapeMarkdownInline).join(', ');
  const rows = hasRows ? ', so these rows are only repositories tagged with exactly that text' : '';
  return `"${escapeMarkdownInline(filter.value)}" is not in the Hub's ${filter.kind} list${similar && `, which has ${similar}`}${rows}. Look it up with ${lookupOf(filter)}.`;
}

/** Says that a value could not be checked. */
function uncheckedFragment(filter: ResolvedFilter): string | undefined {
  if (filter.status !== 'unchecked') return;
  return `The Hub's ${filter.kind} list could not be loaded, so "${escapeMarkdownInline(filter.value)}" was sent unchecked.`;
}

/** What the first page of a language search says beside its rows. Of all filters, only a language does: any other value missing from its list can be the right one, and its rows are then the answer. */
const languageRowFragments = (filters: readonly ResolvedFilter[]): (string | undefined)[] =>
  filters
    .filter(({ kind }) => kind === 'language')
    .flatMap((filter) => [
      languageCodeFragment(filter),
      unlistedFragment(filter, true),
      uncheckedFragment(filter),
    ]);

/** The inputs of a search that name a repository a Space links. */
const linkInputs = (input: SearchOutcome['input']) =>
  (['uses_model', 'uses_dataset'] as const).filter((name) => input[name] !== undefined);

/** Says that rows found by an ID authors typed can be a part of the answer: each spelling finds other rows, and nothing in a full page shows it. The ID that was sent can be the current one or a former one. */
function oneSpellingFragment(input: SearchOutcome['input']): string | undefined {
  if (input.trained_on_dataset !== undefined) {
    return "Rows cover one spelling of trained_on_dataset. Authors type a dataset's current ID, a former one, or its name without the namespace, so search the other spellings too for a complete list.";
  }
  const linked = linkInputs(input);
  if (linked.length === 0) return;
  return `Rows cover one spelling of ${linked.join(' and ')}. A Space can link a repository by its current ID or a former one, so search the other spellings too.`;
}

/** Says that a search by a linked ID misses each Space whose list the Hub cut before that ID. No spelling finds those, and nothing else shows it, with rows or without. */
function cutLinksFragment(input: SearchOutcome['input']): string | undefined {
  const lists = linkInputs(input).map((name) => `the first ${HUB_LINK_CAP} linked ${NAMED[name]}s`);
  if (lists.length === 0) return;
  return `The Hub searches only ${lists.join(' and ')} of a Space, so one that links more can be missing.`;
}

/** The inputs that name an account or a repository, in the order the notice speaks of them. */
const NAME_INPUTS = [
  'author',
  'base_model',
  'trained_on_dataset',
  'uses_model',
  'uses_dataset',
] as const;
type NameInput = (typeof NAME_INPUTS)[number];

const NAMED: Readonly<Record<NameInput, 'account' | 'dataset' | 'model'>> = {
  author: 'account',
  base_model: 'model',
  trained_on_dataset: 'dataset',
  uses_model: 'model',
  uses_dataset: 'dataset',
};

/** What the Hub says of the names a search sent. A name that was not looked up is absent. */
export type NameChecks = { [Input in NameInput]?: NameCheck | undefined };

/** Whether a check shows by itself why nothing matched. */
const isWrongName = (check: NameCheck | undefined): boolean =>
  check?.status === 'other' || check?.status === 'missing';

const NOUN_REPO_TYPE: Readonly<Record<SearchOutcome['noun'], RepoType>> = {
  models: 'model',
  datasets: 'dataset',
  Spaces: 'space',
};

const hasNoPublicRepos = (
  check: Extract<NameCheck, { status: 'exact' | 'other' }>,
  noun: SearchOutcome['noun'],
): boolean => check.counts?.[NOUN_REPO_TYPE[noun]] === 0;

/** Says that a name can be wrong as it was sent, and what to send. A `base_model` with another current ID was sent as that one, so {@link baseModelFragment} speaks of it. */
function wrongNameFragment(
  input: NameInput,
  check: NameCheck | undefined,
  noun: SearchOutcome['noun'],
): string | undefined {
  const kind = NAMED[input];
  if (check?.status === 'other' && input !== 'base_model') {
    const current = escapeMarkdownInline(check.current);
    if (input === 'author' && hasNoPublicRepos(check, noun)) {
      return `The Hub's current name for this account is ${current}, and it has no public ${noun}. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.`;
    }
    return `The Hub's current ${kind === 'account' ? 'name' : 'ID'} for this ${kind} is ${current}; search again with ${input} set to it.`;
  }
  // Models derive from a disabled one, but the Hub gives no record of it.
  if (check?.status === 'missing' || (input === 'base_model' && check?.status === 'disabled')) {
    const sent = `"${escapeMarkdownInline(check.sent)}"`;
    return kind === 'account'
      ? `The Hub has no public user or organization ${sent}, so check the spelling of ${input}.`
      : `The Hub has no public ${kind} ${sent}, so check the spelling of ${input}, unless the ${kind} was deleted or made private: links to it still match.`;
  }
  return;
}

/** Says that a search by `base_model` can have found a part of its models that nothing else marks as one: the ID could not be checked, or it is a former one. When a model moves to another account, the links made before can stay with the former ID, and no search finds both. */
function baseModelFragment(
  { base_model: check }: NameChecks,
  relation: string | undefined,
): string | undefined {
  if (check?.status === 'unchecked') {
    return `The current ID of base_model could not be checked, so "${escapeMarkdownInline(check.sent)}" was sent as written. A former ID, or one in another case, finds only a part of its models or none: search again to check it.`;
  }
  // No model is linked to an ID that differs from the current one in case alone.
  if (check?.status !== 'other' || check.sent.toLowerCase() === check.current.toLowerCase()) return;
  const [current, sent] = [check.current, check.sent].map(escapeMarkdownInline);
  const [without, tag] = relation
    ? ['base_model and base_model_relation', `base_model:${relation}:${sent}`]
    : ['base_model', `base_model:${sent}`];
  return `base_model was read as ${current}, the current ID of ${sent}. Models can still be linked to the former ID alone: to list those, search again without ${without} and with ${tag} in tags.`;
}

/** Says what is known of an author that no check shows to be wrong. */
function authorFragment(check: NameCheck | undefined, noun: SearchOutcome['noun']): string {
  if (check?.status !== 'exact') {
    return 'author must match the namespace exactly, including case.';
  }
  const name = escapeMarkdownInline(check.sent);
  return hasNoPublicRepos(check, noun)
    ? `The Hub has an account named ${name}, and it has no public ${noun}. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.`
    : `author is spelled correctly: the Hub has an account named ${name}.`;
}

/** Says which other spellings authors use for linked IDs that no check shows to be wrong. */
function otherSpellingFragments(names: NameChecks): (string | false | undefined)[] {
  const { trained_on_dataset: trainedOn } = names;
  const linked = [names.uses_model, names.uses_dataset];
  return [
    trainedOn &&
      !isWrongName(trainedOn) &&
      `Authors type dataset IDs by hand, so try a former ID, or ${trainedOn.sent.includes('/') ? 'the name without its namespace' : 'one with a namespace'}.`,
    linked.some((check) => check && !isWrongName(check)) &&
      'A Space can link a repository by a former ID, so try that spelling too.',
  ];
}

/** Whether a page has no rows and no page after it. */
export const isLastAndEmpty = ({ hubCursor, rows }: SearchPage<unknown>): boolean =>
  rows.length === 0 && hubCursor === undefined;

/** What a search asked and got. */
export interface SearchOutcome {
  appliedFilters: readonly string[];
  /** The tool's own input. Only the fields that have a fragment are read. On an empty page, linked IDs are read from `names`. */
  input: {
    author?: string | undefined;
    base_model_relation?: string | undefined;
    cursor?: string | undefined;
    inference_provider?: string | undefined;
    query?: string | undefined;
    tags?: readonly string[] | undefined;
    trained_on_dataset?: string | undefined;
    uses_dataset?: string | undefined;
    uses_model?: string | undefined;
  };
  limitNotice: string | undefined;
  /** What the lookups of `checkNames()` and `resolveBaseModel()` gave. */
  names?: NameChecks;
  noun: 'datasets' | 'models' | 'Spaces';
  page: SearchPage<unknown>;
  /** Filter values that were checked against a vocabulary. */
  resolved?: readonly ResolvedFilter[];
}

/** Composes a search's notice. On an empty page a wrong name leads, since it is the likeliest reason. */
export function searchNotice({
  appliedFilters,
  input,
  limitNotice,
  names = {},
  noun,
  page,
  resolved = [],
}: SearchOutcome): string | undefined {
  const isEmpty = isLastAndEmpty(page);
  const always = [limitNotice, ...resolved.map(languageFragment)];
  const isFirstPage = input.cursor === undefined;
  if (!isFirstPage) return joinNotices(...always, isEmpty && EMPTY_PAGE_NOTICE);
  if (!isEmpty) {
    return joinNotices(
      ...always,
      baseModelFragment(names, input.base_model_relation),
      ...languageRowFragments(resolved),
      oneSpellingFragment(input),
      cutLinksFragment(input),
    );
  }
  return joinNotices(
    ...always,
    `No ${noun} matched.`,
    ...NAME_INPUTS.map((name) => wrongNameFragment(name, names[name], noun)),
    baseModelFragment(names, input.base_model_relation),
    ...resolved.map(languageCodeFragment),
    ...resolved.map((filter) => unlistedFragment(filter, false)),
    ...resolved.map(uncheckedFragment),
    input.author !== undefined && !isWrongName(names.author) && authorFragment(names.author, noun),
    input.query !== undefined &&
      'query matches words in repository IDs, not card text; try fewer words.',
    ...otherSpellingFragments(names),
    cutLinksFragment(input),
    input.inference_provider !== undefined &&
      'inference_provider counts only models a provider serves now, so a valid name can match none.',
    input.tags !== undefined && 'tags must match exactly, including case.',
    appliedFilters.length > 1 && 'Filters combine with AND; drop one and search again.',
  );
}
