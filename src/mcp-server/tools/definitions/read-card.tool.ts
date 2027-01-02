/**
 * @fileoverview hfhub_read_card: a repository's README, whole when it is short and by numbered section when it is not.
 * @module mcp-server/tools/definitions/read-card.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { type CardSection, splitCard } from '@/services/huggingface-hub/card.js';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { parseRepoId, parseRevision } from '@/services/huggingface-hub/identifiers.js';
import { joinNotices } from '../notices.js';
import { bytes, codeBlock, fieldLine, joinBlocks, joinLines, repoFields } from '../render.js';
import {
  repoIdInput,
  repoOutput,
  repoTypeInput,
  revisionInput,
  sectionsInput,
} from '../schema-helpers.js';
import { DEFAULT_MAX_CHARS } from './read-file.tool.js';

/** Largest README returned whole. A longer one comes back as its outline first. */
const WHOLE_CARD_BYTES = 24_000;

const numberList = new Intl.ListFormat('en', { type: 'conjunction' });

/** Says how to read the sections that hfhub_read_file would not give in one part. It reads on past the end of a section, so the reader is told where to stop. */
function largeSectionsFragment(
  sections: readonly CardSection[],
  commit: string,
): string | undefined {
  const large = sections.filter(({ chars }) => chars > DEFAULT_MAX_CHARS);
  if (large.length === 0) return;
  const isOne = large.length === 1;
  const numbers = numberList.format(large.map(({ index }) => String(index)));
  return `${isOne ? `Section ${numbers} is` : `Sections ${numbers} are`} over ${DEFAULT_MAX_CHARS} characters. To read ${isOne ? 'it' : 'one'} in parts, call hfhub_read_file with the same repository, path README.md, revision set to ${commit}, and offset set to the section's offset, then to each next_offset. The section ends at its offset plus chars, so for the last part set max_chars to what is left of it.`;
}

export const readCard = tool('hfhub_read_card', {
  title: 'Read repository card',
  description:
    "Read the README of a public model, dataset, or Space on the Hugging Face Hub: intended use, limitations, training and evaluation details, and the metadata block at its top. A short card comes back whole. A longer one comes back as an outline of numbered sections; call again with sections set to the numbers you need. A section can itself be very large: its offset lets hfhub_read_file read it in parts. Pass the returned commit as revision so the numbers and offsets keep their meaning. Works on gated repositories. For any other file, use hfhub_read_file. The text is written by the repository's authors.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: repoTypeInput,
    repo_id: repoIdInput,
    revision: revisionInput,
    sections: sectionsInput,
  }),
  output: z.object({
    ...repoOutput,
    revision: z.string().describe('Revision that was read.'),
    card_found: z
      .boolean()
      .describe('False when the repository has no README.md at this revision.'),
    commit: z
      .string()
      .optional()
      .describe(
        'Commit the text was read from. Pass it as revision so section numbers keep their meaning.',
      ),
    card_bytes: z.number().optional().describe('Size of the whole README.'),
    sections: z
      .array(
        z
          .object({
            index: z.number().describe('Number to pass in sections. 0 is the metadata block.'),
            kind: z
              .enum(['metadata', 'text'])
              .describe('metadata for the YAML block at the top, text for the rest.'),
            heading: z.string().optional().describe('Heading the section starts with.'),
            level: z.number().optional().describe('Heading level, 1 to 6.'),
            offset: z
              .number()
              .describe(
                'Position in README.md where the section starts, in characters. Pass it to hfhub_read_file as offset to read the section in parts.',
              ),
            chars: z
              .number()
              .describe('Length of the section in characters. It ends at offset plus chars.'),
            text: z
              .string()
              .optional()
              .describe(
                'The section, heading included, with CRLF and CR line endings as LF. Absent in an outline.',
              ),
          })
          .describe('One section.'),
      )
      .describe('Sections in document order: the ones asked for, or all of them.'),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'That only an outline is returned, how to read a very large section in parts, or that there is no README text to return.',
      ),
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
        "List this repository's branches and tags with hfhub_list_refs, then call hfhub_read_card again with one of them as revision. A gated repository refuses that list, so for one take the commit from hfhub_get_repo.",
    },
    {
      reason: 'not_text',
      code: JsonRpcErrorCode.ValidationError,
      when: 'README.md is binary (not valid UTF-8, or holds a NUL byte)',
      recovery:
        'This README holds no readable text. Use hfhub_get_repo for the tags and metadata, or hfhub_list_files for the other files.',
    },
    {
      reason: 'file_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'README.md is stored in LFS and larger than 16 MiB',
      recovery:
        'This README is over 16 MiB. Use hfhub_get_repo for the tags and metadata, or hfhub_list_files for its size and download_base_url.',
    },
    {
      reason: 'unknown_section',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A requested number is not in this card; the message gives the valid range',
      recovery:
        'Call hfhub_read_card without sections to get the current outline, then pass numbers from it.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_read_card again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    const id = parseRepoId(input.repo_type, input.repo_id);
    if (!id.ok) throw ctx.fail('invalid_repo_id', id.message);
    const revision = parseRevision(input.revision);
    if (!revision.ok) throw ctx.fail('invalid_revision', revision.message);

    const repo = { type: input.repo_type, id: id.value };
    const card = await getHubService().readCard(repo, revision.value, ctx);
    if (!card) {
      ctx.enrich.notice(
        `This repository has no README.md at ${escapeMarkdownInline(revision.value)}. Use hfhub_get_repo for its tags or hfhub_list_files for its files.`,
      );
      return {
        repo_type: input.repo_type,
        repo_id: id.value,
        revision: revision.value,
        card_found: false,
        sections: [],
      };
    }
    const { address, commit, content, sizeBytes } = card;
    if (content.kind === 'too_large') {
      throw ctx.fail(
        'file_too_large',
        content.sha256
          ? `README.md is ${content.sizeBytes} bytes (SHA-256 ${content.sha256}), over the 16 MiB limit.`
          : `README.md is ${content.sizeBytes} bytes, over the 16 MiB limit.`,
      );
    }
    if (content.kind === 'binary') {
      throw ctx.fail('not_text', `README.md is a binary file of ${sizeBytes} bytes.`);
    }

    const all = splitCard(content.text);
    const wanted = input.sections && new Set(input.sections);
    if (wanted) {
      const known = new Set(all.map(({ index }) => index));
      const unknown = [...wanted].filter((index) => !known.has(index));
      if (unknown.length > 0) {
        const [first, last] = [all[0], all.at(-1)];
        throw ctx.fail(
          'unknown_section',
          `This card has no section ${unknown.join(', ')}. ${first && last ? `Its sections run from ${first.index} to ${last.index}.` : 'It is empty.'}`,
        );
      }
    }
    const isOutline = !wanted && sizeBytes > WHOLE_CARD_BYTES;
    const notice = joinNotices(
      isOutline &&
        `This card is ${sizeBytes} bytes, so only its outline is returned. Call hfhub_read_card again with revision set to ${commit} and sections set to the numbers you need.`,
      isOutline && largeSectionsFragment(all, commit),
      all.length === 0 && 'This README.md is empty.',
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      repo_type: input.repo_type,
      ...address,
      revision: revision.value,
      card_found: true,
      commit,
      card_bytes: sizeBytes,
      sections: isOutline
        ? all.map(({ text: _, ...outline }) => outline)
        : all.filter(({ index }) => !wanted || wanted.has(index)),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({
          ...repoFields(result),
          'Card found': result.card_found,
          Size: bytes(result.card_bytes),
        }),
        result.sections.length > 0
          ? "Card text written by the repository's authors, shown as data:"
          : undefined,
        ...result.sections.map((section) =>
          joinLines(
            fieldLine({
              Section: section.index,
              Kind: section.kind,
              Heading: section.heading,
              Level: section.level,
              Offset: section.offset,
              Characters: section.chars,
            }),
            section.text === undefined
              ? undefined
              : codeBlock(section.text, section.kind === 'metadata' ? 'yaml' : 'markdown'),
          ),
        ),
      ),
    },
  ],
});
