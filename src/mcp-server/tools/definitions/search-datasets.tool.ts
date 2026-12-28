/**
 * @fileoverview hfhub_search_datasets: one page of public datasets, filtered and ranked by the Hub.
 * @module mcp-server/tools/definitions/search-datasets.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { isNamespace, parseArxivId } from '@/services/huggingface-hub/identifiers.js';
import { hasLetterOrDigit } from '@/services/huggingface-hub/plain-text.js';
import {
  DATASET_SORTS,
  type DatasetSearch,
  SIZE_CATEGORIES,
  type VocabularyKind,
} from '@/services/huggingface-hub/types.js';
import { applyCountLimit, countLimit, HUB_PAGE_CAP } from '../count-limit.js';
import { hubCursor } from '../cursor.js';
import {
  languageFields,
  languagesCountOutput,
  ROW_LIST_ITEMS,
  shortenLists,
} from '../long-lists.js';
import { checkNames } from '../name-checks.js';
import { listFilters, searchEnrichment, searchNotice, searchTrailer } from '../notices.js';
import {
  activityFields,
  bytes,
  code,
  fieldLine,
  joinBlocks,
  joinLines,
  licenseField,
  nextPageLine,
} from '../render.js';
import {
  activityOutput,
  arxivIdInput,
  authorInput,
  cursorInput,
  downloadOutput,
  foldEnum,
  gatedInput,
  languageInput,
  latinQueryInput,
  licenseInput,
  MAX_CHARS,
  optionalText,
  searchCursorOutput,
  tagsInput,
} from '../schema-helpers.js';

const TOOL = 'hfhub_search_datasets';

export const searchDatasets = tool(TOOL, {
  title: 'Search Hub datasets',
  description: `Search public datasets on the Hugging Face Hub by task, language, license, row-count bucket, modality, file format, author, paper, or gating, and rank them by downloads, likes, trend, date, or size in bytes. Filters combine with AND. The query matches words in repository IDs, not descriptions. Each row gives the dataset's description excerpt, tasks, declared licenses, row-count bucket, size in bytes, formats, languages, gating, and downloads. A row shows the first ${ROW_LIST_ITEMS} languages; for the rest, call hfhub_get_repo with full_lists. The Hub reports no match total; next_cursor can lead to an empty page. Get exact filter values from hfhub_lookup_vocabulary with repo_type dataset, and open one dataset with hfhub_get_repo. To find benchmarks that have a leaderboard, pass benchmark:official in tags; hfhub_get_repo reads the leaderboard.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    query: latinQueryInput,
    author: authorInput,
    task: optionalText(MAX_CHARS.filterValue).describe(
      'Task category, such as question-answering. The task_categories: prefix is optional. Finer tasks go in tags, as task_ids:extractive-qa.',
    ),
    language: languageInput,
    license: licenseInput,
    size_category: z
      .preprocess(foldEnum(SIZE_CATEGORIES), z.enum(SIZE_CATEGORIES).optional())
      .describe('Bucket for the number of rows, not bytes.'),
    modality: optionalText(MAX_CHARS.filterValue).describe(
      'Kind of data, such as text, image, or audio. The modality: prefix is optional.',
    ),
    format: optionalText(MAX_CHARS.filterValue).describe(
      'File format, such as parquet, json, or csv. The format: prefix is optional.',
    ),
    arxiv_id: arxivIdInput,
    gated: gatedInput,
    tags: tagsInput.describe(
      'Other tags a dataset must carry, up to 10, each exactly as a record shows it, such as task_ids:extractive-qa or library:pandas. A record gives its languages apart from its tags: pass one as language, and any more here in the form language:fr.',
    ),
    sort: z
      .preprocess(foldEnum(DATASET_SORTS), z.enum(DATASET_SORTS).default('downloads'))
      .describe(
        'Sort order, always descending: downloads (last 30 days), likes, trending, created, modified, or size (bytes).',
      ),
    limit: countLimit(HUB_PAGE_CAP, 10).describe(
      `Datasets to return per page, at most ${HUB_PAGE_CAP}.`,
    ),
    cursor: cursorInput,
  }),
  output: z.object({
    datasets: z
      .array(
        z
          .object({
            repo_id: z.string().describe('Dataset ID. Pass it to the other tools as repo_id.'),
            description: z
              .string()
              .optional()
              .describe("The Hub's excerpt of the README, cut at about 1,200 characters."),
            tasks: z.array(z.string()).describe('Task categories. Empty when none is tagged.'),
            size_category: z
              .string()
              .optional()
              .describe(
                'Bucket for the number of rows. hfhub_get_repo with dataset_structure reads the row counts.',
              ),
            main_branch_bytes: z
              .number()
              .optional()
              .describe('Size of the files on the main branch.'),
            modalities: z.array(z.string()).describe('Kinds of data. Empty when none is tagged.'),
            formats: z.array(z.string()).describe('File formats. Empty when none is tagged.'),
            languages: z
              .array(z.string())
              .describe(
                `The first ${ROW_LIST_ITEMS} language codes tagged. Empty when none is tagged.`,
              ),
            ...languagesCountOutput,
            ...downloadOutput,
            ...activityOutput,
          })
          .describe('One dataset.'),
      )
      .describe('Datasets on this page, in sort order.'),
    next_cursor: searchCursorOutput,
  }),
  enrichment: searchEnrichment,
  enrichmentTrailer: searchTrailer,
  errors: [
    {
      reason: 'invalid_author',
      code: JsonRpcErrorCode.ValidationError,
      when: 'author is not a Hub namespace or profile address',
      recovery:
        'Pass the namespace before the slash as author, or the whole repository ID as query.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'a filter has no value after its prefix',
      recovery:
        'Pass a value after the prefix or omit the filter. Check hfhub_lookup_vocabulary for values.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'query has no letter or digit',
      recovery:
        'Pass a word from the repository ID as query, or omit query to search with the other filters alone, then call hfhub_search_datasets again.',
    },
    {
      reason: 'invalid_arxiv_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'arxiv_id is not in the form 2401.12345',
      recovery:
        'Pass arxiv_id as four digits, a dot, and four or five digits, such as 2401.12345, then call hfhub_search_datasets again.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed, came from another call, or was refused by the Hub',
      recovery:
        'Repeat hfhub_search_datasets with the same arguments that returned this cursor, or omit cursor to start from the first page.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_search_datasets again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    ctx.enrich({ appliedSort: input.sort, appliedFilters: [] });
    if (input.query !== undefined && !hasLetterOrDigit(input.query)) {
      throw ctx.fail('invalid_query', 'query has no letter or digit to match in a repository ID.');
    }
    if (input.author !== undefined && !isNamespace(input.author)) {
      throw ctx.fail('invalid_author', 'author must name one Hub user or organization.');
    }
    const arxivId = input.arxiv_id === undefined ? undefined : parseArxivId(input.arxiv_id);
    if (arxivId?.ok === false) throw ctx.fail('invalid_arxiv_id', arxivId.message);

    const service = getHubService();
    const resolve = (kind: VocabularyKind, value: string | undefined) =>
      value === undefined ? undefined : service.resolveFilterValue('dataset', kind, value, ctx);
    const [task, language, license, modality, format] = await Promise.all([
      resolve('task', input.task),
      resolve('language', input.language),
      resolve('license', input.license),
      resolve('modality', input.modality),
      resolve('format', input.format),
    ]);

    const search = {
      query: input.query,
      author: input.author,
      task: task?.value,
      language: language?.value,
      license: license?.value,
      sizeCategory: input.size_category,
      modality: modality?.value,
      format: format?.value,
      arxivId: arxivId?.value,
      gated: input.gated,
      tags: input.tags,
      sort: input.sort,
    } satisfies Omit<DatasetSearch, 'hubCursor' | 'limit'>;
    const appliedFilters = listFilters({
      query: search.query,
      author: search.author,
      task: search.task,
      language: search.language,
      license: search.license,
      size_category: search.sizeCategory,
      modality: search.modality,
      format: search.format,
      arxiv_id: search.arxivId,
      gated: search.gated,
      tags: search.tags,
    });
    ctx.enrich({ appliedFilters });

    const cursors = hubCursor(TOOL, search);
    const start = cursors.read(input.cursor);
    if (!start.ok) throw ctx.fail('invalid_cursor', start.message);

    const limit = applyCountLimit(input.limit, HUB_PAGE_CAP, TOOL);
    const page = await service.searchDatasets(
      { ...search, limit: limit.applied, hubCursor: start.value },
      ctx,
    );
    const names = await checkNames({ author: search.author }, { cursor: input.cursor, page }, ctx);
    const notice = searchNotice({
      noun: 'datasets',
      input,
      appliedFilters,
      limitNotice: limit.notice,
      names,
      page,
      resolved: [task, language, license, modality, format].filter(
        (filter) => filter !== undefined,
      ),
    });
    if (notice) ctx.enrich.notice(notice);

    return {
      datasets: page.rows.map((dataset) => shortenLists(dataset, ROW_LIST_ITEMS)),
      ...(page.hubCursor !== undefined && { next_cursor: cursors.write(page.hubCursor) }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({ 'Datasets on this page': result.datasets.length }),
        ...result.datasets.map((dataset) =>
          joinBlocks(
            joinLines(
              `### ${escapeMarkdownInline(dataset.repo_id)}`,
              dataset.description && escapeMarkdownInline(dataset.description),
            ),
            joinLines(
              fieldLine({
                Tasks: dataset.tasks,
                License: licenseField(dataset.licenses),
                Gated: dataset.gated,
                Rows: code(dataset.size_category),
                'Main branch size': bytes(dataset.main_branch_bytes),
              }),
              fieldLine({
                Modalities: dataset.modalities,
                Formats: dataset.formats,
                ...languageFields(dataset),
              }),
              fieldLine(activityFields(dataset)),
            ),
          ),
        ),
        nextPageLine(result.next_cursor),
      ),
    },
  ],
});
