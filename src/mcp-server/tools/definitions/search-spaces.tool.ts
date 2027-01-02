/**
 * @fileoverview hfhub_search_spaces: one page of public Spaces, filtered and ranked by the Hub.
 * @module mcp-server/tools/definitions/search-spaces.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { isNamespace, parseRepoId } from '@/services/huggingface-hub/identifiers.js';
import { hasLetterOrDigit } from '@/services/huggingface-hub/plain-text.js';
import {
  HUB_LINK_CAP,
  SPACE_SDKS,
  SPACE_SORTS,
  type SpaceSearch,
} from '@/services/huggingface-hub/types.js';
import { applyCountLimit, countLimit, HUB_PAGE_CAP } from '../count-limit.js';
import { hubCursor } from '../cursor.js';
import { linkFields, linkLimitsOutput, ROW_LIST_ITEMS, shortenLists } from '../long-lists.js';
import { checkNames } from '../name-checks.js';
import {
  joinNotices,
  listFilters,
  sdkNotice,
  searchEnrichment,
  searchNotice,
  searchTrailer,
} from '../notices.js';
import {
  activityFields,
  fieldLine,
  joinBlocks,
  joinLines,
  licenseField,
  nextPageLine,
} from '../render.js';
import {
  activityOutput,
  authorInput,
  cursorInput,
  foldEnum,
  latinQueryInput,
  MAX_CHARS,
  optionalText,
  searchCursorOutput,
  tagsInput,
} from '../schema-helpers.js';

const TOOL = 'hfhub_search_spaces';

export const searchSpaces = tool(TOOL, {
  title: 'Search Hub Spaces',
  description: `Search public Spaces, the demo apps hosted on the Hugging Face Hub, by SDK tag, author, tag, or the model or dataset they use. Filters combine with AND. The query matches words in repository IDs, not titles or descriptions. Each row gives the title, short description, configured SDK, running state, declared license, linked models and datasets, and likes. A row shows the first ${ROW_LIST_ITEMS} linked models and the first ${ROW_LIST_ITEMS} linked datasets; for the rest, call hfhub_get_repo with full_lists. Spaces have no download counts, and the Hub cannot filter them by license. The Hub reports no match total; next_cursor can lead to an empty page. Open one Space with hfhub_get_repo.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    query: latinQueryInput,
    author: authorInput,
    sdk: z
      .preprocess(foldEnum(SPACE_SDKS), z.enum(SPACE_SDKS).optional())
      .describe('SDK tag a Space must carry. Its configured SDK can differ.'),
    uses_model: optionalText(MAX_CHARS.id).describe(
      `ID of a model the Space links. Matches only the spelling the Space lists: gpt2 and openai-community/gpt2 find different Spaces. The Hub searches only the first ${HUB_LINK_CAP} linked models of a Space, so one that links more can be missing.`,
    ),
    uses_dataset: optionalText(MAX_CHARS.id).describe(
      `ID of a dataset the Space links, in the spelling the Space lists. The Hub searches only the first ${HUB_LINK_CAP} linked datasets of a Space, so one that links more can be missing.`,
    ),
    tags: tagsInput.describe(
      'Other tags a Space must carry, up to 10, each exactly as a record shows it. mcp-server finds Spaces that expose an MCP server.',
    ),
    sort: z
      .preprocess(foldEnum(SPACE_SORTS), z.enum(SPACE_SORTS).default('likes'))
      .describe('Sort order, always descending: likes, trending, created, or modified.'),
    limit: countLimit(HUB_PAGE_CAP, 25).describe(
      `Spaces to return per page, at most ${HUB_PAGE_CAP}.`,
    ),
    cursor: cursorInput,
  }),
  output: z.object({
    spaces: z
      .array(
        z
          .object({
            repo_id: z.string().describe('Space ID. Pass it to the other tools as repo_id.'),
            title: z.string().optional().describe('Title the author gave it.'),
            short_description: z.string().optional().describe("The author's one-line summary."),
            sdk: z.string().optional().describe('Configured SDK, when the Hub reports it.'),
            runtime_stage: z
              .string()
              .optional()
              .describe(
                'Running state as the Hub reports it, such as RUNNING, SLEEPING, PAUSED, or RUNTIME_ERROR. Read runtime_error on hfhub_get_repo for why a Space failed or paused.',
              ),
            models: z
              .array(z.string())
              .describe(`IDs of the first ${ROW_LIST_ITEMS} models it links. Empty when none.`),
            datasets: z
              .array(z.string())
              .describe(`IDs of the first ${ROW_LIST_ITEMS} datasets it links. Empty when none.`),
            ...linkLimitsOutput,
            ...activityOutput,
          })
          .describe('One Space.'),
      )
      .describe('Spaces on this page, in sort order.'),
    next_cursor: searchCursorOutput,
  }),
  enrichment: {
    ...searchEnrichment,
    notice: searchEnrichment.notice.describe(
      'A lowered limit, a difference between the SDK tag and configured SDK, incomplete matches, or why nothing matched and what to try, including corrected account and repository names.',
    ),
  },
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
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'query has no letter or digit',
      recovery:
        'Pass a word from the repository ID as query, or omit query to search with the other filters alone, then call hfhub_search_spaces again.',
    },
    {
      reason: 'invalid_repo_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'uses_model or uses_dataset is not a Hub ID',
      recovery:
        'Pass uses_model as hfhub_search_models returns repo_id, and uses_dataset as hfhub_search_datasets returns it.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed, came from another call, or was refused by the Hub',
      recovery:
        'Repeat hfhub_search_spaces with the same arguments that returned this cursor, or omit cursor to start from the first page.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_search_spaces again with the same arguments.',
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
    const usesModel =
      input.uses_model === undefined ? undefined : parseRepoId('model', input.uses_model);
    if (usesModel?.ok === false) {
      throw ctx.fail('invalid_repo_id', `uses_model must be a model ID: ${usesModel.message}`);
    }
    const usesDataset =
      input.uses_dataset === undefined ? undefined : parseRepoId('dataset', input.uses_dataset);
    if (usesDataset?.ok === false) {
      throw ctx.fail(
        'invalid_repo_id',
        `uses_dataset must be a dataset ID: ${usesDataset.message}`,
      );
    }

    const search = {
      query: input.query,
      author: input.author,
      sdk: input.sdk,
      usesModel: usesModel?.value,
      usesDataset: usesDataset?.value,
      tags: input.tags,
      sort: input.sort,
    } satisfies Omit<SpaceSearch, 'hubCursor' | 'limit'>;
    const appliedFilters = listFilters({
      query: search.query,
      author: search.author,
      sdk: search.sdk,
      uses_model: search.usesModel,
      uses_dataset: search.usesDataset,
      tags: search.tags,
    });
    ctx.enrich({ appliedFilters });

    const cursors = hubCursor(TOOL, search);
    const start = cursors.read(input.cursor);
    if (!start.ok) throw ctx.fail('invalid_cursor', start.message);

    const limit = applyCountLimit(input.limit, HUB_PAGE_CAP, TOOL);
    const page = await getHubService().searchSpaces(
      { ...search, limit: limit.applied, hubCursor: start.value },
      ctx,
    );
    const names = await checkNames(
      { author: search.author, uses_model: search.usesModel, uses_dataset: search.usesDataset },
      { cursor: input.cursor, page },
      ctx,
    );
    const notice = joinNotices(
      searchNotice({
        noun: 'Spaces',
        input,
        appliedFilters,
        limitNotice: limit.notice,
        names,
        page,
      }),
      sdkNotice(input.sdk, page.rows),
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      spaces: page.rows.map((space) => shortenLists(space, ROW_LIST_ITEMS)),
      ...(page.hubCursor !== undefined && { next_cursor: cursors.write(page.hubCursor) }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({ 'Spaces on this page': result.spaces.length }),
        ...result.spaces.map((space) =>
          joinLines(
            `### ${escapeMarkdownInline(space.repo_id)}`,
            fieldLine({ Title: space.title, Description: space.short_description }),
            fieldLine({
              'Configured SDK': space.sdk,
              State: space.runtime_stage,
              License: licenseField(space.licenses),
            }),
            fieldLine(linkFields(space)),
            fieldLine(activityFields(space)),
          ),
        ),
        nextPageLine(result.next_cursor),
      ),
    },
  ],
});
