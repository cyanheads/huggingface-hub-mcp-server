/**
 * @fileoverview hfhub_lookup_vocabulary: the tag values the Hub publishes for models and datasets, which the search filters take.
 * @module mcp-server/tools/definitions/lookup-vocabulary.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import {
  VOCABULARY_KINDS,
  VOCABULARY_REPO_TYPES,
  type VocabularyKind,
} from '@/services/huggingface-hub/types.js';
import { countLimit } from '../count-limit.js';
import { offsetCursor, pageRows } from '../cursor.js';
import { EMPTY_PAGE_NOTICE, joinNotices } from '../notices.js';
import { code, codeSpan, fieldLine, joinBlocks, joinLines, nextPageLine } from '../render.js';
import {
  cursorInput,
  filterByWords,
  foldEnum,
  foldRepoType,
  hasNameFragment,
  nameContainsInput,
  nextCursorOutput,
} from '../schema-helpers.js';

const TOOL = 'hfhub_lookup_vocabulary';

/** The search input that takes each kind's values. A kind without one for models exists for datasets alone. */
const FILTER_INPUTS: Readonly<Record<VocabularyKind, { dataset: string; model?: string }>> = {
  task: { model: 'task', dataset: 'task' },
  subtask: { dataset: 'tags' },
  library: { model: 'library', dataset: 'tags' },
  license: { model: 'license', dataset: 'license' },
  language: { model: 'language', dataset: 'language' },
  modality: { dataset: 'modality' },
  format: { dataset: 'format' },
  size_category: { dataset: 'size_category' },
  other: { model: 'tags', dataset: 'tags' },
};

export const lookupVocabulary = tool(TOOL, {
  title: 'Look up Hub tag values',
  description:
    'List the tag values the Hugging Face Hub publishes for models or datasets: tasks, subtasks, libraries, licenses, languages, modalities, file formats, row-count buckets, and other tags. Use it to find the exact value for a search filter, or to decode a tag seen on a repository. Narrow the list with name_contains, which matches values, labels, and tags, so "Japanese" finds ja. The lists are the Hub\'s own and are not complete: a value missing here, a library above all, can still be in use.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: z
      .preprocess(foldRepoType, z.enum(VOCABULARY_REPO_TYPES))
      .describe('Repository type the values belong to. The Hub publishes no list for Spaces.'),
    kind: z
      .preprocess(foldEnum(VOCABULARY_KINDS), z.enum(VOCABULARY_KINDS))
      .describe(
        'Which list to read. subtask, modality, format, and size_category exist for datasets only.',
      ),
    name_contains: nameContainsInput.describe(
      'Words to find in a value, its label, or its tag, such as Japanese or license:mit. Every word must appear. Matching ignores case, accents, and the style of dashes and quotes. Include a fragment that remains after removing accents, or omit for the whole list.',
    ),
    limit: countLimit(undefined, 25).describe('Entries to return per page.'),
    cursor: cursorInput,
  }),
  output: z.object({
    repo_type: z.enum(VOCABULARY_REPO_TYPES).describe('Repository type the values belong to.'),
    kind: z.enum(VOCABULARY_KINDS).describe('The list that was read.'),
    filter_input: z.string().describe('Input of the matching search tool that takes these values.'),
    fetched_at: z.string().describe('When this copy was read from the Hub (ISO 8601).'),
    entries: z
      .array(
        z
          .object({
            value: z.string().describe('The value to pass to filter_input.'),
            label: z.string().describe('Display name.'),
            tag: z
              .string()
              .describe(
                'The whole tag, as tags inputs take it. A record shows it among its tags, or a language in languages.',
              ),
            group: z
              .string()
              .optional()
              .describe(
                'Task family, on task lists: nlp, cv, audio, multimodal, tabular, rl, or other.',
              ),
          })
          .describe('One tag value.'),
      )
      .describe('Tag values, in the order the Hub lists them.'),
    next_cursor: nextCursorOutput,
  }),
  enrichment: {
    totalCount: z
      .number()
      .describe('Exact number of entries in the list, after name_contains when it is set.'),
    notice: z
      .string()
      .optional()
      .describe('Why the page is empty, or that this copy of the list could not be refreshed.'),
  },
  errors: [
    {
      reason: 'unsupported_kind',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The kind exists only for datasets and repo_type is model',
      recovery:
        'Call hfhub_lookup_vocabulary with repo_type dataset, or choose task, library, license, language, or other for models.',
    },
    {
      reason: 'vocabulary_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The list was never loaded and the Hub cannot be read',
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Call hfhub_lookup_vocabulary again in a minute, or search with your best value: hfhub_search_models and hfhub_search_datasets also send a value they cannot check.',
    },
    {
      reason: 'invalid_name_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Nothing remains in name_contains after removing accents and spaces',
      recovery: 'Pass a visible name fragment in name_contains, or omit it to list all entries.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed or came from another call',
      recovery:
        'Repeat hfhub_lookup_vocabulary with the same arguments that returned this cursor, or omit cursor to start from the first page.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_lookup_vocabulary again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    ctx.enrich.total(0);
    const { kind, name_contains, repo_type } = input;
    const filterInput = FILTER_INPUTS[kind][repo_type];
    if (filterInput === undefined) {
      throw ctx.fail('unsupported_kind', `The Hub publishes no ${kind} list for models.`);
    }
    if (name_contains !== undefined && !hasNameFragment(name_contains)) {
      throw ctx.fail(
        'invalid_name_filter',
        'Removing accents leaves no text to match in name_contains.',
      );
    }
    const cursors = offsetCursor(TOOL, { repo_type, kind, name_contains });
    const start = cursors.read(input.cursor);
    if (!start.ok) throw ctx.fail('invalid_cursor', start.message);

    const vocabulary = await getHubService().getVocabulary(repo_type, kind, ctx);
    const entries =
      name_contains === undefined
        ? vocabulary.entries
        : filterByWords(vocabulary.entries, name_contains, ({ label, tag, value }) => [
            value,
            label,
            tag,
          ]);
    const page = pageRows(entries, start.value ?? 0, input.limit);

    ctx.enrich.total(entries.length);
    const notice = joinNotices(
      entries.length === 0 &&
        name_contains !== undefined &&
        `No ${kind} contains "${escapeMarkdownInline(name_contains)}". Call hfhub_lookup_vocabulary without name_contains to list all ${vocabulary.entries.length}.`,
      page.rows.length === 0 && entries.length > 0 && EMPTY_PAGE_NOTICE,
      vocabulary.stale &&
        `The Hub could not be reached to refresh this list; this is the copy read at ${vocabulary.fetchedAt}.`,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      repo_type,
      kind,
      filter_input: filterInput,
      fetched_at: vocabulary.fetchedAt,
      entries: page.rows,
      ...(page.nextOffset !== undefined && { next_cursor: cursors.write(page.nextOffset) }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({
          Type: result.repo_type,
          Kind: result.kind,
          'Search input': code(result.filter_input),
          'Read from the Hub': result.fetched_at,
        }),
        joinLines(
          ...result.entries.map(
            (entry) =>
              `- ${codeSpan(entry.value)} | ${fieldLine({
                Label: entry.label,
                Tag: code(entry.tag),
                Group: entry.group,
              })}`,
          ),
        ),
        nextPageLine(result.next_cursor),
      ),
    },
  ],
});
