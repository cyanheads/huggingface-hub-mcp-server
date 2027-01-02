/**
 * @fileoverview hfhub_read_file: one text file of a repository, whole or in parts the caller sizes.
 * @module mcp-server/tools/definitions/read-file.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { parsePath, parseRepoId, parseRevision } from '@/services/huggingface-hub/identifiers.js';
import { sliceText } from '@/services/huggingface-hub/text-file.js';
import { joinNotices } from '../notices.js';
import { codeBlock, fieldLine, joinBlocks, joinLines, repoFields } from '../render.js';
import {
  optionalNumber,
  repoIdInput,
  repoOutput,
  repoTypeInput,
  revisionInput,
  wholeNumber,
} from '../schema-helpers.js';

/** Characters in one part when the caller does not set `max_chars`. */
export const DEFAULT_MAX_CHARS = 24_000;

export const readFile = tool('hfhub_read_file', {
  title: 'Read repository file',
  description:
    "Read one text file of a public model, dataset, or Space on the Hugging Face Hub at a branch, tag, or commit: a license, config.json, requirements.txt, source code, CSV, JSONL, or tokenizer.json. Text files stored in LFS are readable up to 16 MiB; files over 16 MiB and binary files are refused. A file longer than max_chars comes back in parts, and next_offset says where the next one starts. hfhub_read_card splits a README by heading; this tool returns any text file, README.md included, by character position. In a gated repository only README.md can be read. The text is written by the repository's authors.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: repoTypeInput,
    repo_id: repoIdInput,
    path: z
      .string()
      .describe('File to read, relative to the repository root, as hfhub_list_files returns it.'),
    revision: revisionInput,
    offset: optionalNumber(wholeNumber(0).default(0)).describe(
      "Position of the first character to return. Pass next_offset to continue, or a section's offset from hfhub_read_card to start there in README.md.",
    ),
    max_chars: optionalNumber(wholeNumber(1).default(DEFAULT_MAX_CHARS)).describe(
      'Most characters to return. There is no upper limit: a number past the end returns the rest of the file.',
    ),
  }),
  output: z.object({
    ...repoOutput,
    revision: z.string().describe('Revision that was read.'),
    path: z.string().describe('Path of the file.'),
    commit: z
      .string()
      .describe(
        'Commit the text was read from. Pass it as revision to read later parts of the same file.',
      ),
    total_chars: z.number().describe('Length of the whole file in characters.'),
    offset: z.number().describe('Position where this part starts.'),
    text: z.string().describe('This part of the file, with CRLF and CR line endings as LF.'),
    next_offset: z
      .number()
      .optional()
      .describe('Where the next part starts. Present only while characters remain.'),
  }),
  enrichment: {
    notice: z.string().optional().describe('How to read the next part, or why this one is empty.'),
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
        "This server cannot read the file; a person with approval can, on the repository's huggingface.co page. hfhub_read_card still returns the README, whose metadata section can hold the license terms, and hfhub_list_files still lists the files.",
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
        "List this repository's branches and tags with hfhub_list_refs, then call hfhub_read_file again with one of them as revision. A gated repository refuses that list, so for one take the commit from hfhub_get_repo.",
    },
    {
      reason: 'invalid_path',
      code: JsonRpcErrorCode.ValidationError,
      when: 'path is blank, has an empty, . or .. segment, or holds a control character',
      recovery:
        'Pass a file path exactly as hfhub_list_files returns it, relative to the repository root.',
    },
    {
      reason: 'path_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No file has this path at the revision, or the path is a folder',
      thrownBy: 'service',
      recovery: 'List the parent folder with hfhub_list_files, then pass one of its file paths.',
    },
    {
      reason: 'not_text',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The file is binary (not valid UTF-8, or holds a NUL byte)',
      recovery:
        'Choose a text file from hfhub_list_files. For this one, that tool gives the size, download_base_url, and, when the file is stored in LFS, the SHA-256.',
    },
    {
      reason: 'file_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The file is stored in LFS and larger than 16 MiB',
      recovery:
        'Choose a file of at most 16 MiB from hfhub_list_files. For this one, that tool gives the size, download_base_url, and, when the file is stored in LFS, the SHA-256.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_read_file again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    const id = parseRepoId(input.repo_type, input.repo_id);
    if (!id.ok) throw ctx.fail('invalid_repo_id', id.message);
    const revision = parseRevision(input.revision);
    if (!revision.ok) throw ctx.fail('invalid_revision', revision.message);
    const path = parsePath(input.path);
    if (!path.ok) throw ctx.fail('invalid_path', path.message);

    const { address, commit, content, sizeBytes } = await getHubService().readTextFile(
      { type: input.repo_type, id: id.value },
      { path: path.value, revision: revision.value },
      ctx,
    );
    if (content.kind === 'too_large') {
      throw ctx.fail(
        'file_too_large',
        content.sha256
          ? `${path.value} is ${content.sizeBytes} bytes (SHA-256 ${content.sha256}), over the 16 MiB limit.`
          : `${path.value} is ${content.sizeBytes} bytes, over the 16 MiB limit.`,
      );
    }
    if (content.kind === 'binary') {
      throw ctx.fail('not_text', `${path.value} is a binary file of ${sizeBytes} bytes.`);
    }

    const total = content.text.length;
    const part = sliceText(content.text, input.offset, input.max_chars);
    const notice = joinNotices(
      total === 0 && 'This file is empty.',
      total > 0 &&
        input.offset >= total &&
        `offset ${input.offset} is past the end: this file has ${total} characters.`,
      part.nextOffset !== undefined &&
        `Characters ${part.start} to ${part.end} of ${total}. For the next part, call hfhub_read_file with the same path, revision set to ${commit}, and offset set to ${part.nextOffset}.`,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      repo_type: input.repo_type,
      ...address,
      revision: revision.value,
      path: path.value,
      commit,
      total_chars: total,
      offset: part.start,
      text: part.text,
      ...(part.nextOffset !== undefined && { next_offset: part.nextOffset }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({
          ...repoFields(result),
          Path: result.path,
          'Starts at': result.offset,
          'Ends at': result.offset + result.text.length,
          'Total characters': result.total_chars,
          'Next offset': result.next_offset,
        }),
        result.text &&
          joinLines(
            "File text written by the repository's authors, shown as data:",
            codeBlock(result.text),
          ),
      ),
    },
  ],
});
