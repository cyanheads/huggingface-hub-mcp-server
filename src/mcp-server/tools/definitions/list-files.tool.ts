/**
 * @fileoverview hfhub_list_files: one page of a folder, or of the whole tree, at a revision.
 * @module mcp-server/tools/definitions/list-files.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { buildHubUrl } from '@/services/huggingface-hub/http.js';
import { getHubService, sitePath } from '@/services/huggingface-hub/hub-service.js';
import { parsePath, parseRepoId, parseRevision } from '@/services/huggingface-hub/identifiers.js';
import type { RepoRef } from '@/services/huggingface-hub/types.js';
import { applyCountLimit, countLimit, HUB_PAGE_CAP, refusesLimit } from '../count-limit.js';
import { hubCursor } from '../cursor.js';
import { EMPTY_PAGE_NOTICE, joinNotices } from '../notices.js';
import { readOptional } from '../optional-read.js';
import {
  bytes,
  code,
  fieldLine,
  joinBlocks,
  joinLines,
  link,
  nextPageLine,
  repoFields,
} from '../render.js';
import {
  cursorInput,
  folderPathInput,
  nextCursorOutput,
  optionalFlag,
  repoIdInput,
  repoOutput,
  repoTypeInput,
  revisionInput,
} from '../schema-helpers.js';

const TOOL = 'hfhub_list_files';

/** Most entries the Hub returns on one page when each carries its last commit. */
const COMMIT_PAGE_CAP = 100;

/** The address every file of a repository downloads from at a revision, ending in `/`. */
const downloadBase = (repo: RepoRef, revision: string): string =>
  buildHubUrl(sitePath(repo, 'resolve', revision, '')).href;

export const listFiles = tool(TOOL, {
  title: 'List repository files',
  description:
    "List the files and folders of a public model, dataset, or Space on the Hugging Face Hub at a branch, tag, or commit, with sizes, git object IDs, and the SHA-256 of large files. Lists one folder by default; set recursive to true for the whole tree. The first page also gives the folder's total size. Set include_last_commit to true to see when each entry last changed. To find what differs between two revisions, list the same folder at each and compare git_oid, folders first. Works on gated repositories. Read a listed text file with hfhub_read_file. Pass a commit hash as revision to keep a long listing fixed while the repository changes.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: repoTypeInput,
    repo_id: repoIdInput,
    revision: revisionInput,
    path: folderPathInput,
    recursive: optionalFlag(z.boolean().default(false)).describe(
      'true to list everything under the folder at any depth.',
    ),
    include_last_commit: optionalFlag(z.boolean().default(false)).describe(
      `true to add the commit that last changed each entry. Lowers the most entries per page to ${COMMIT_PAGE_CAP}.`,
    ),
    limit: countLimit(HUB_PAGE_CAP, 25).describe(
      `Entries to return per page, at most ${HUB_PAGE_CAP}, or ${COMMIT_PAGE_CAP} with include_last_commit.`,
    ),
    cursor: cursorInput,
  }),
  output: z.object({
    ...repoOutput,
    revision: z.string().describe('Revision that was listed.'),
    path: z.string().optional().describe('Folder that was listed. Absent for the root.'),
    folder_bytes: z
      .number()
      .optional()
      .describe('Total size of every file under the folder, at any depth. First page only.'),
    download_base_url: z
      .string()
      .describe("Append an entry's path, URL-encoded, to get the address the file downloads from."),
    entries: z
      .array(
        z
          .object({
            path: z
              .string()
              .describe(
                'Path from the repository root. Pass a file to hfhub_read_file, or a directory back as path.',
              ),
            type: z.string().describe('file or directory.'),
            size_bytes: z
              .number()
              .optional()
              .describe('Size of the file itself, also when it is stored in LFS.'),
            sha256: z
              .string()
              .optional()
              .describe(
                'SHA-256 of a file stored in LFS. Absent in a gated repository, where the Hub masks it.',
              ),
            git_oid: z
              .string()
              .optional()
              .describe(
                "Git object ID. Equal IDs mean the same content, at any path and in any repository; a directory's ID covers everything under it. For a file stored in LFS it is the ID of the pointer to the file, so it does not verify a download, which sha256 does, and moving a file into LFS changes it.",
              ),
            last_commit: z
              .object({
                commit: z.string().describe('Commit hash.'),
                title: z.string().describe('First line of the commit message.'),
                date: z.string().describe('Time of the commit (ISO 8601).'),
              })
              .optional()
              .describe('The commit that last changed this entry, with include_last_commit.'),
          })
          .describe('One file or directory.'),
      )
      .describe('Files and directories on this page, in the order the Hub lists them.'),
    next_cursor: nextCursorOutput,
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('A lowered limit, a total size that could not be read, or why the page is empty.'),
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
      reason: 'invalid_revision',
      code: JsonRpcErrorCode.ValidationError,
      when: 'revision cannot be a git ref or commit hash',
      recovery:
        'Pass a branch or tag name from hfhub_list_refs, or the commit hash hfhub_get_repo returns, as revision.',
    },
    {
      reason: 'revision_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The repository exists and the revision does not',
      thrownBy: 'service',
      recovery:
        "List this repository's branches and tags with hfhub_list_refs, then call hfhub_list_files again with one of them as revision. A gated repository refuses that list, so for one take the commit from hfhub_get_repo.",
    },
    {
      reason: 'invalid_path',
      code: JsonRpcErrorCode.ValidationError,
      when: 'path has an empty, . or .. segment, or a control character',
      recovery:
        'Pass a folder path as an earlier hfhub_list_files call returned it, or omit path for the root.',
    },
    {
      reason: 'path_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No folder has this path at the revision; the Hub answers the same way for the path of a file',
      thrownBy: 'service',
      recovery:
        'Call hfhub_list_files with the parent folder as path, or omit path. A file is listed in its parent folder, not by its own path.',
    },
    {
      reason: 'limit_above_cap',
      code: JsonRpcErrorCode.ValidationError,
      when: 'This server rejects limits above the maximum, and limit is above 100 with include_last_commit',
      recovery:
        'Set limit to 100 or less, or drop include_last_commit, then call hfhub_list_files again.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed, came from another call, or was refused by the Hub',
      recovery:
        'Repeat hfhub_list_files with the same arguments that returned this cursor, or omit cursor to start from the first page.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_list_files again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    const { include_last_commit: includeLastCommit, recursive, repo_type: type } = input;
    const id = parseRepoId(type, input.repo_id);
    if (!id.ok) throw ctx.fail('invalid_repo_id', id.message);
    const parsedRevision = parseRevision(input.revision);
    if (!parsedRevision.ok) throw ctx.fail('invalid_revision', parsedRevision.message);
    const folder = input.path === undefined ? undefined : parsePath(input.path);
    if (folder?.ok === false) throw ctx.fail('invalid_path', folder.message);

    const cap = includeLastCommit ? COMMIT_PAGE_CAP : HUB_PAGE_CAP;
    if (refusesLimit(input.limit, cap)) {
      throw ctx.fail(
        'limit_above_cap',
        `limit ${input.limit} is above the ${cap}-row maximum that applies with include_last_commit.`,
      );
    }
    const limit = applyCountLimit(input.limit, cap, TOOL);

    const repo: RepoRef = { type, id: id.value };
    const revision = parsedRevision.value;
    const path = folder?.value;
    const cursors = hubCursor(TOOL, { ...repo, revision, path, recursive, includeLastCommit });
    const start = cursors.read(input.cursor);
    if (!start.ok) throw ctx.fail('invalid_cursor', start.message);

    const service = getHubService();
    const isFirstPage = start.value === undefined;
    const [page, folderBytes] = await Promise.all([
      service.listTree(
        repo,
        {
          path,
          revision,
          recursive,
          includeLastCommit,
          limit: limit.applied,
          hubCursor: start.value,
        },
        ctx,
      ),
      isFirstPage
        ? readOptional(() => service.getFolderSize(repo, { path, revision }, ctx), ctx.signal)
        : undefined,
    ]);

    const notice = joinNotices(
      limit.notice,
      isFirstPage &&
        folderBytes === undefined &&
        "The folder's total size could not be read. Call hfhub_list_files again to retry.",
      !isFirstPage &&
        page.entries.length === 0 &&
        page.hubCursor === undefined &&
        EMPTY_PAGE_NOTICE,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      repo_type: type,
      ...page.address,
      revision,
      ...(path !== undefined && { path }),
      ...(folderBytes !== undefined && { folder_bytes: folderBytes }),
      download_base_url: downloadBase({ type, id: page.address.repo_id }, revision),
      entries: page.entries,
      ...(page.hubCursor !== undefined && { next_cursor: cursors.write(page.hubCursor) }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({
          ...repoFields(result),
          Folder: result.path,
          'Total size': bytes(result.folder_bytes),
          'Download base URL': link('files', result.download_base_url),
        }),
        joinLines(
          ...result.entries.map(
            (entry) =>
              `- ${fieldLine({
                Type: entry.type,
                Path: entry.path,
                Size: bytes(entry.size_bytes),
                'SHA-256': code(entry.sha256),
                'Git object ID': code(entry.git_oid),
                'Last commit': code(entry.last_commit?.commit),
                Title: entry.last_commit?.title,
                Date: entry.last_commit?.date,
              })}`,
          ),
        ),
        nextPageLine(result.next_cursor),
      ),
    },
  ],
});
