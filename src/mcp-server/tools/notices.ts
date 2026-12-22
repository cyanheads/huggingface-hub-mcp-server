/**
 * @fileoverview The `notice` of the list tools and the enrichment block the three searches share. A notice is Markdown, so text from a caller or the Hub is escaped inside it.
 * @module mcp-server/tools/notices
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { ResolvedFilter, SearchPage } from '@/services/huggingface-hub/types.js';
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
      'Every filter as it was sent, as name=value. Shows how a task, library, language, license, modality, or format was read. Empty when unfiltered.',
    ),
  notice: z
    .string()
    .optional()
    .describe('A lowered limit, how a language was read, or why nothing matched and what to try.'),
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

/** Says how a language name was read when several codes carry it. */
function languageFragment({ input, otherCodes, value }: ResolvedFilter): string | undefined {
  if (otherCodes.length === 0) return;
  const others = otherCodes.map(escapeMarkdownInline).join(', ');
  return `Language "${escapeMarkdownInline(input)}" was read as ${escapeMarkdownInline(value)}; ${others} ${otherCodes.length > 1 ? 'are' : 'is'} also in use.`;
}

/** Says that an unlisted value may be why nothing matched, and where to look it up. */
function unlistedFragment(filter: ResolvedFilter): string | undefined {
  if (filter.status !== 'unlisted') return;
  const similar = filter.suggestions.map(escapeMarkdownInline).join(', ');
  return `"${escapeMarkdownInline(filter.value)}" is not in the Hub's ${filter.kind} list${similar && `, which has ${similar}`}. Look it up with hfhub_lookup_vocabulary (repo_type: ${filter.repoType}, kind: ${filter.kind}).`;
}

/** Says that a value could not be checked. */
function uncheckedFragment(filter: ResolvedFilter): string | undefined {
  if (filter.status !== 'unchecked') return;
  return `The Hub's ${filter.kind} list could not be loaded, so "${escapeMarkdownInline(filter.value)}" was sent unchecked.`;
}

/** What a search asked and got. */
export interface SearchOutcome {
  appliedFilters: readonly string[];
  /** The tool's own input. Only the fields that have a fragment are read. */
  input: {
    author?: string | undefined;
    base_model?: string | undefined;
    cursor?: string | undefined;
    query?: string | undefined;
    tags?: readonly string[] | undefined;
    trained_on_dataset?: string | undefined;
    uses_dataset?: string | undefined;
    uses_model?: string | undefined;
  };
  limitNotice: string | undefined;
  noun: 'datasets' | 'models' | 'Spaces';
  page: SearchPage<unknown>;
  /** Filter values that were checked against a vocabulary. */
  resolved?: readonly ResolvedFilter[];
}

/** Composes a search's notice. */
export function searchNotice({
  appliedFilters,
  input,
  limitNotice,
  noun,
  page,
  resolved = [],
}: SearchOutcome): string | undefined {
  const isEmpty = page.rows.length === 0 && page.hubCursor === undefined;
  const always = [limitNotice, ...resolved.map(languageFragment)];
  if (!isEmpty) return joinNotices(...always);
  if (input.cursor !== undefined) return joinNotices(...always, EMPTY_PAGE_NOTICE);
  return joinNotices(
    ...always,
    `No ${noun} matched.`,
    ...resolved.map(unlistedFragment),
    ...resolved.map(uncheckedFragment),
    input.author !== undefined && 'author must match the namespace exactly, including case.',
    input.query !== undefined &&
      'query matches words in repository IDs, not card text; try fewer words.',
    input.base_model !== undefined &&
      'base_model must be the current ID of the parent; hfhub_get_repo gives it for a former one.',
    input.trained_on_dataset !== undefined &&
      'Authors type dataset IDs by hand, so try the name without its namespace.',
    (input.uses_model ?? input.uses_dataset) !== undefined &&
      'A Space can link a repository by a former ID, so try that spelling too.',
    input.tags !== undefined && 'tags must match exactly, including case.',
    appliedFilters.length > 1 && 'Filters combine with AND; drop one and search again.',
  );
}
