/**
 * @fileoverview hfhub_list_refs: the branches, tags, and converted copies of a repository, filtered and paged here because the Hub returns them all at once.
 * @module mcp-server/tools/definitions/list-refs.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { parseRepoId } from '@/services/huggingface-hub/identifiers.js';
import type { RepoRef } from '@/services/huggingface-hub/types.js';
import { countLimit } from '../count-limit.js';
import { offsetCursor, pageRows } from '../cursor.js';
import { EMPTY_PAGE_NOTICE, joinNotices } from '../notices.js';
import { code, fieldLine, joinBlocks, joinLines, nextPageLine, repoFields } from '../render.js';
import {
  cursorInput,
  filterByWords,
  hasNameFragment,
  nameContainsInput,
  nextCursorOutput,
  repoIdInput,
  repoOutput,
  repoTypeInput,
} from '../schema-helpers.js';

const TOOL = 'hfhub_list_refs';

export const listRefs = tool(TOOL, {
  title: 'List repository refs',
  description:
    "List the branches and tags of a public model, dataset, or Space on the Hugging Face Hub with the commit each points to, plus copies the Hub converted, such as a dataset's Parquet version. Training checkpoints and quantized variants are often kept as branches. Filter by words in the name with name_contains. Pass a returned revision to hfhub_list_files, hfhub_read_card, or hfhub_read_file. Pull request refs are left out. Not available for gated repositories.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: repoTypeInput,
    repo_id: repoIdInput,
    name_contains: nameContainsInput.describe(
      'Words to find in a branch or tag name. Every word must appear. Matching ignores case, accents, and the style of dashes and quotes. Include a fragment that remains after removing accents, or omit for all refs.',
    ),
    limit: countLimit(undefined, 25).describe('Refs to return per page.'),
    cursor: cursorInput,
  }),
  output: z.object({
    ...repoOutput,
    refs: z
      .array(
        z
          .object({
            kind: z
              .enum(['branch', 'tag', 'convert'])
              .describe('branch, tag, or convert for a copy the Hub converted.'),
            name: z.string().describe('Name of the branch, tag, or conversion.'),
            revision: z.string().describe('The value to pass to the other tools as revision.'),
            commit: z.string().describe('Commit it points to.'),
          })
          .describe('One ref.'),
      )
      .describe(
        'Branches first, then tags, then conversions, each in the order the Hub lists them.',
      ),
    next_cursor: nextCursorOutput,
  }),
  enrichment: {
    totalCount: z.number().describe('Exact number of refs, after name_contains when it is set.'),
    notice: z.string().optional().describe('Why the page is empty.'),
  },
  errors: [
    {
      reason: 'invalid_repo_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'repo_id is not a Hub ID, or its type prefix contradicts repo_type',
      recovery:
        'Pass repo_id as namespace/name, exactly as hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces returns it, with the matching repo_type.',
    },
    {
      reason: 'repo_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The Hub has no public repository with this type and ID; a private repository answers the same way',
      thrownBy: 'service',
      recovery:
        'Check repo_type and the spelling, or find the repository with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces. Private repositories are never returned.',
    },
    {
      reason: 'repo_disabled',
      code: JsonRpcErrorCode.Forbidden,
      when: 'The Hub has disabled access to the repository',
      thrownBy: 'service',
      recovery:
        'Hugging Face has disabled this repository. Choose another with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces.',
    },
    {
      reason: 'repo_gated',
      code: JsonRpcErrorCode.Forbidden,
      when: 'The repository is gated',
      thrownBy: 'service',
      recovery:
        'This server cannot read the branches and tags of a gated repository. Call hfhub_get_repo for the current commit, or pass a revision you already know to hfhub_list_files.',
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
        'Repeat hfhub_list_refs with the same arguments that returned this cursor, or omit cursor to start from the first page.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_list_refs again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    ctx.enrich.total(0);
    const { name_contains, repo_type: type } = input;
    const id = parseRepoId(type, input.repo_id);
    if (!id.ok) throw ctx.fail('invalid_repo_id', id.message);
    if (name_contains !== undefined && !hasNameFragment(name_contains)) {
      throw ctx.fail(
        'invalid_name_filter',
        'Removing accents leaves no text to match in name_contains.',
      );
    }
    const repo: RepoRef = { type, id: id.value };
    const cursors = offsetCursor(TOOL, { ...repo, name_contains });
    const start = cursors.read(input.cursor);
    if (!start.ok) throw ctx.fail('invalid_cursor', start.message);

    const { address, refs: all } = await getHubService().listRefs(repo, ctx);
    const refs =
      name_contains === undefined ? all : filterByWords(all, name_contains, ({ name }) => [name]);
    const page = pageRows(refs, start.value ?? 0, input.limit);

    ctx.enrich.total(refs.length);
    const notice = joinNotices(
      refs.length === 0 &&
        name_contains !== undefined &&
        `No branch or tag name contains "${escapeMarkdownInline(name_contains)}". Call hfhub_list_refs without name_contains to list all ${all.length}.`,
      page.rows.length === 0 && refs.length > 0 && EMPTY_PAGE_NOTICE,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      repo_type: type,
      ...address,
      refs: page.rows,
      ...(page.nextOffset !== undefined && { next_cursor: cursors.write(page.nextOffset) }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine(repoFields(result)),
        joinLines(
          ...result.refs.map(
            (ref) =>
              `- ${fieldLine({
                Kind: ref.kind,
                Name: ref.name,
                Revision: code(ref.revision),
                Commit: code(ref.commit),
              })}`,
          ),
        ),
        nextPageLine(result.next_cursor),
      ),
    },
  ],
});
