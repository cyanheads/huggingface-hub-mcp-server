/**
 * @fileoverview Markdown for the tools' `format()`. Repository authors write most of what is rendered here, so a string is escaped unless a helper has already made it safe.
 * @module mcp-server/tools/render
 */

import { escapeMarkdownInline, markdown, markdownLink } from '@cyanheads/mcp-ts-core/utils';

/** Finished Markdown, which {@link fieldLine} places as it is. */
export interface Markdown {
  readonly markdown: string;
}

/** What a labeled field can hold. Strings are escaped, and an empty list reads `none`. */
export type FieldValue = boolean | Markdown | number | readonly string[] | string | undefined;

/** Fields by label, in the order they are shown. An undefined one is left out. */
export type Fields = Readonly<Record<string, FieldValue>>;

/**
 * `value` as an inline code span that reads back unchanged, for text a caller copies into another call. A value with a line break is escaped as text instead: a span turns a line break into a space, and a blank line ends it.
 */
export const codeSpan = (value: string): string =>
  /[\r\n]/.test(value) ? escapeMarkdownInline(value) : markdown().inlineCode(value).build();

/** {@link codeSpan} as a field: a revision, a commit hash, or an exact input value. */
export const code = (value: string | undefined): Markdown | undefined =>
  value === undefined ? undefined : { markdown: codeSpan(value) };

/** A link as a field. A URL that is not absolute `http(s)` renders as text. */
export const link = (label: string, url: string | undefined): Markdown | undefined =>
  url === undefined ? undefined : { markdown: markdownLink(label, url) };

/** A size as a field, exact. */
export const bytes = (size: number | undefined): string | undefined =>
  size === undefined ? undefined : `${size} bytes`;

/** `text` verbatim in a fenced block that nothing inside it can close. */
export const codeBlock = (text: string, language?: 'markdown' | 'yaml'): string =>
  markdown().codeBlock(text, language).build();

function renderValue(value: Exclude<FieldValue, undefined>): string {
  if (typeof value === 'string') return escapeMarkdownInline(value);
  if (typeof value !== 'object') return String(value);
  if ('markdown' in value) return value.markdown;
  return value.length > 0 ? value.map(escapeMarkdownInline).join(', ') : 'none';
}

/** The fields that have a value, on one line as `**Label:** value`. Empty when none has. */
export const fieldLine = (fields: Fields): string =>
  Object.entries(fields)
    .flatMap(([label, value]) =>
      value === undefined ? [] : [`**${label}:** ${renderValue(value)}`],
    )
    .join(' | ');

/** Joins lines into one block, leaving out empty ones. */
export const joinLines = (...lines: readonly (string | undefined)[]): string =>
  lines.filter(Boolean).join('\n');

/** Joins blocks with a blank line between them, leaving out empty ones. */
export const joinBlocks = (...blocks: readonly (string | undefined)[]): string =>
  blocks.filter(Boolean).join('\n\n');

/** The closing line of a list. Undefined when no page follows. */
export const nextPageLine = (nextCursor: string | undefined): string | undefined =>
  nextCursor === undefined
    ? undefined
    : `Next page: same arguments, with cursor ${codeSpan(nextCursor)}`;

/** What a repository tool read, for the line its `content[]` opens with. */
export const repoFields = (result: {
  commit?: string | undefined;
  repo_id: string;
  repo_type: string;
  requested_id?: string | undefined;
  revision?: string | undefined;
}): Fields => ({
  Type: result.repo_type,
  Repository: result.repo_id,
  'Requested as': result.requested_id,
  Revision: code(result.revision),
  Commit: code(result.commit),
});

/** Declared licenses as a field. */
export const licenseField = (licenses: readonly string[]): FieldValue =>
  licenses.length > 0 ? licenses : 'not declared';

/** Use and dates, which every search row and repository record carries. */
export const activityFields = (row: {
  created_at?: string | undefined;
  downloads_30d?: number | undefined;
  downloads_all_time?: number | undefined;
  last_modified?: string | undefined;
  likes?: number | undefined;
  trending_score?: number | undefined;
}): Fields => ({
  'Downloads (30 days)': row.downloads_30d,
  'Downloads (all time)': row.downloads_all_time,
  Likes: row.likes,
  'Trending score': row.trending_score,
  Created: row.created_at,
  Modified: row.last_modified,
});
