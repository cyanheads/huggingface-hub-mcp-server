/**
 * @fileoverview hfhub_get_repo: one repository's record, with the Hub's security scan and benchmark scores on request.
 * @module mcp-server/tools/definitions/get-repo.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { parseRepoId } from '@/services/huggingface-hub/identifiers.js';
import { isGated } from '@/services/huggingface-hub/normalize.js';
import { plainValue } from '@/services/huggingface-hub/plain-text.js';
import type { RepoRef } from '@/services/huggingface-hub/types.js';
import { countLimit } from '../count-limit.js';
import {
  evaluationOutput,
  evaluationResultLines,
  leaderboardLines,
  readEvaluation,
} from '../evaluation.js';
import { joinNotices } from '../notices.js';
import { readOptional } from '../optional-read.js';
import {
  activityFields,
  bytes,
  code,
  fieldLine,
  joinBlocks,
  joinLines,
  licenseField,
  link,
} from '../render.js';
import {
  activityOutput,
  downloadOutput,
  MAX_CHARS,
  optionalFlag,
  optionalText,
  repoIdInput,
  repoOutput,
  repoTypeInput,
} from '../schema-helpers.js';

/** A named group of field lines. Undefined when none of its fields has a value. */
function group(title: string, ...lines: readonly string[]): string | undefined {
  const body = joinLines(...lines);
  return body && `### ${title}\n${body}`;
}

export const getRepo = tool('hfhub_get_repo', {
  title: 'Get Hub repository',
  description:
    "Read one public model, dataset, or Space on the Hugging Face Hub: declared license and its link, current commit, size, likes, papers, and every tag. Models and datasets add gating, downloads, and languages. Models also add task, library, parameter counts, base models, a newer version the author names, training datasets, counts of derived models, and the hosted APIs that serve the model. Datasets also add tasks, row-count bucket, modalities, and formats. Spaces add SDK and version, entry file, hardware, running state, app URL, and linked models and datasets. Set security_scan to true to include files the Hub's malware and pickle scanners flagged, and evaluation_results to true for the benchmark scores of a model or the leaderboard of a benchmark dataset. An old or re-cased ID resolves to the current one. Read the README with hfhub_read_card, a license or configuration file with hfhub_read_file, and list files with hfhub_list_files.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: repoTypeInput,
    repo_id: repoIdInput,
    security_scan: optionalFlag(z.boolean().default(false)).describe(
      "Also read the Hub's malware and pickle scan of the current commit. Takes about a second more, so ask for it only when it matters.",
    ),
    evaluation_results: optionalFlag(z.boolean().default(false)).describe(
      'Also read benchmark scores: the results of a model, or the leaderboard of a benchmark dataset. Spaces have none.',
    ),
    evaluation_limit: countLimit(undefined, 25).describe(
      'Results or leaderboard rows to return. total_count says how many there are.',
    ),
    leaderboard_task: optionalText(MAX_CHARS.filterValue, plainValue).describe(
      "Datasets only: the task whose leaderboard to read, exactly as the dataset's eval.yaml or a model's evaluation_results give it. Works without evaluation_results. Omit to let the Hub choose the task.",
    ),
  }),
  output: z.object({
    ...repoOutput,
    hub_url: z.string().describe('Page of the repository on huggingface.co.'),
    commit: z
      .string()
      .optional()
      .describe(
        'Head of the main branch. Pass it as revision to keep later reads on this version.',
      ),
    title: z.string().optional().describe('Title the author gave the Space.'),
    short_description: z
      .string()
      .optional()
      .describe("The author's one-line summary of the Space."),
    pretty_name: z.string().optional().describe('Display name the author gave the dataset.'),
    description: z
      .string()
      .optional()
      .describe("The Hub's excerpt of the dataset's README, cut at about 1,200 characters."),
    disabled: z.boolean().optional().describe('Whether Hugging Face has disabled the repository.'),
    license_name: z
      .string()
      .optional()
      .describe('Name of the license, which authors give when licenses holds other.'),
    license_link: z
      .string()
      .optional()
      .describe('Where the license text is: a URL, or a path inside the repository.'),
    ...downloadOutput,
    ...activityOutput,
    stored_bytes_all_revisions: z
      .number()
      .optional()
      .describe(
        'Everything the repository stores across all revisions, often several times the size of one. hfhub_list_files gives the size of one revision.',
      ),
    task: z.string().optional().describe('Primary task of the model.'),
    library: z.string().optional().describe('Library the model is made for.'),
    parameter_count: z
      .number()
      .optional()
      .describe(
        'Parameters of the model, read from safetensors file headers. Absent for repositories without such files, GGUF ones included, and low when the repository holds part of the weights.',
      ),
    parameters_by_dtype: z
      .array(
        z
          .object({
            dtype: z.string().describe('Number format, such as BF16.'),
            count: z.number().describe('Parameters stored in it.'),
          })
          .describe('One number format.'),
      )
      .optional()
      .describe("The model's safetensors parameters by number format."),
    safetensors_bytes: z
      .number()
      .optional()
      .describe("Total size of the model's safetensors files."),
    gguf: z
      .object({
        architecture: z.string().optional().describe('Model architecture, such as llama.'),
        context_length: z.number().optional().describe('Context length in tokens.'),
        file_parameter_count: z.number().optional().describe('Parameters in that one file.'),
      })
      .optional()
      .describe(
        'What one GGUF file of the repository states. The Hub picks the file, which can be an adapter or an image projector instead of the model, so check a small count or an architecture such as clip against the file sizes in hfhub_list_files.',
      ),
    base_model_relation: z.string().optional().describe('How the model derives from base_models.'),
    base_models: z
      .array(z.string())
      .optional()
      .describe(
        'IDs of the models this model derives from, as the Hub links them. When unlisted_card_keys names base_model, the card declares more.',
      ),
    newer_version: z
      .string()
      .optional()
      .describe(
        'ID of the model the author names as a newer version of this one. Shown as declared, so it may no longer exist and may itself have a newer version.',
      ),
    training_datasets: z
      .array(z.string())
      .optional()
      .describe('Datasets the author lists as training data, as typed. Empty when none is listed.'),
    derived_model_counts: z
      .array(
        z
          .object({
            relation: z.string().describe('How they derive from this model, such as finetune.'),
            count: z.number().describe('Number of models.'),
          })
          .describe('One relation.'),
      )
      .optional()
      .describe(
        'Models on the Hub that derive from this one. List them with hfhub_search_models and base_model.',
      ),
    inference_providers: z
      .array(
        z
          .object({
            provider: z
              .string()
              .describe(
                'Name of the provider, as inference_provider of hfhub_search_models takes it.',
              ),
            provider_model_id: z
              .string()
              .optional()
              .describe(
                "The provider's own name for the model, or for the endpoint that loads an adapter. Not a Hub ID.",
              ),
            task: z
              .string()
              .optional()
              .describe('Task the provider serves it for, such as conversational.'),
            status: z
              .string()
              .optional()
              .describe("live, or error when the Hub's last check of the provider failed."),
            adapter: z
              .string()
              .optional()
              .describe('Kind of adapter the model is, such as lora. Absent for a full model.'),
          })
          .describe('One provider.'),
      )
      .optional()
      .describe(
        'Hosted APIs the Hub lists for the model. Empty when it lists none, which says nothing about running the model yourself, and absent when the Hub does not say. The list can change without a new commit.',
      ),
    tasks: z.array(z.string()).optional().describe('Task categories of the dataset.'),
    subtasks: z.array(z.string()).optional().describe('Finer tasks of the dataset.'),
    modalities: z.array(z.string()).optional().describe('Kinds of data in the dataset.'),
    formats: z.array(z.string()).optional().describe('File formats of the dataset.'),
    size_category: z.string().optional().describe('Bucket for the number of rows in the dataset.'),
    main_branch_bytes: z
      .number()
      .optional()
      .describe("Size of the files on the dataset's main branch."),
    sdk: z.string().optional().describe('SDK the Space is built on.'),
    sdk_version: z.string().optional().describe('Version of the SDK.'),
    app_file: z
      .string()
      .optional()
      .describe('Entry file of the Space. Read it with hfhub_read_file.'),
    runtime_stage: z
      .string()
      .optional()
      .describe(
        'Running state of the Space as the Hub reports it, such as RUNNING, SLEEPING, PAUSED, or RUNTIME_ERROR.',
      ),
    hardware: z.string().optional().describe('Hardware the Space is set to run on.'),
    app_url: z.string().optional().describe('Address the Space is served at.'),
    models: z.array(z.string()).optional().describe('IDs of every model the Space links.'),
    datasets: z.array(z.string()).optional().describe('IDs of every dataset the Space links.'),
    languages: z
      .array(z.string())
      .optional()
      .describe('Language codes of a model or dataset. Empty when none is declared.'),
    arxiv_ids: z.array(z.string()).describe('arXiv IDs of the papers it is tagged with.'),
    dois: z.array(z.string()).describe('DOIs it is tagged with.'),
    tags: z.array(z.string()).describe('Every tag, unmodified.'),
    unlisted_card_keys: z
      .array(z.string())
      .describe(
        'Keys of the README metadata block that no field here and no tag shows. Read their values in section 0 of hfhub_read_card.',
      ),
    security_scan: z
      .object({
        scan_complete: z.boolean().describe('Whether the Hub has finished scanning.'),
        flagged_files: z
          .array(
            z
              .object({
                path: z.string().describe('Path of the file.'),
                level: z
                  .string()
                  .describe(
                    "The Hub's verdict: unscanned, safe, queued, error, caution, suspicious, or unsafe.",
                  ),
              })
              .describe('One file with a finding.'),
          )
          .describe(
            'Files with a finding. A pickle file that scanned clean is not listed, so an empty list does not mean the repository has none.',
          ),
      })
      .optional()
      .describe('Present when security_scan was true and the scan could be read.'),
    ...evaluationOutput,
  }),
  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe('True when evaluation_limit left scores out. Absent otherwise.'),
    notice: z
      .string()
      .optional()
      .describe(
        'What a missing or custom license, a gated repository, or a newer version means for the next step, how far scores can be relied on, which of them are not shown and why, or that a part you asked for could not be read.',
      ),
  },
  enrichmentTrailer: { truncated: { label: 'Truncated' } },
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
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_get_repo again with the same arguments.',
    },
  ],

  async handler(input, ctx) {
    const id = parseRepoId(input.repo_type, input.repo_id);
    if (!id.ok) throw ctx.fail('invalid_repo_id', id.message);

    const service = getHubService();
    const repo: RepoRef = { type: input.repo_type, id: id.value };
    const recordRead = service.getRepo(repo, ctx);
    const [record, scan, evaluation] = await Promise.all([
      recordRead,
      input.security_scan
        ? readOptional(() => service.getSecurityScan(repo, ctx), ctx.signal)
        : undefined,
      readEvaluation(input, repo, recordRead, ctx),
    ]);

    const notice = joinNotices(
      record.licenses.length === 0 &&
        'The author declared no license. The README may state terms in prose: read it with hfhub_read_card.',
      record.licenses.includes('other') &&
        `The license is "other": the terms are the author's own. See license_name and license_link, and read a license file in this repository with hfhub_read_file.`,
      isGated(record.gated) &&
        'This repository is gated. Its metadata, README, and file list are readable here; its other files and its branches and tags are not, and need approval on huggingface.co.',
      input.security_scan &&
        scan === undefined &&
        'The security scan could not be read. Call hfhub_get_repo again to retry.',
      evaluation.notice,
      // Last, because the fragments before it speak of this repository and this one names another.
      record.newer_version !== undefined &&
        `The author names ${escapeMarkdownInline(record.newer_version)} as a newer version of this model. To see whether another follows it, call hfhub_get_repo with that ID.`,
    );
    if (notice) ctx.enrich.notice(notice);
    if (evaluation.isCut) ctx.enrich({ truncated: true });

    return { ...record, ...(scan && { security_scan: scan }), ...evaluation.fields };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        `## ${escapeMarkdownInline(result.repo_id)}`,
        joinLines(
          fieldLine({
            Type: result.repo_type,
            'Requested as': result.requested_id,
            Commit: code(result.commit),
            'Hub page': link('huggingface.co', result.hub_url),
          }),
          fieldLine({
            Title: result.title,
            Summary: result.short_description,
            Name: result.pretty_name,
          }),
        ),
        result.description && escapeMarkdownInline(result.description),
        group(
          'License and access',
          fieldLine({
            License: licenseField(result.licenses),
            'License name': result.license_name,
            'License link': link('license', result.license_link),
            Gated: result.gated,
            Disabled: result.disabled,
          }),
        ),
        group(
          'Size and use',
          fieldLine({
            Parameters: result.parameter_count,
            'Parameters by dtype': result.parameters_by_dtype?.map(
              ({ count, dtype }) => `${dtype} ${count}`,
            ),
            'Safetensors size': bytes(result.safetensors_bytes),
            'Parameters in one GGUF file': result.gguf?.file_parameter_count,
            Rows: code(result.size_category),
            'Main branch size': bytes(result.main_branch_bytes),
            'Stored across all revisions': bytes(result.stored_bytes_all_revisions),
          }),
          fieldLine(activityFields(result)),
        ),
        group(
          'Lineage and structure',
          fieldLine({
            Task: result.task,
            Library: result.library,
            'GGUF architecture': result.gguf?.architecture,
            'GGUF context length': result.gguf?.context_length,
            Tasks: result.tasks,
            Subtasks: result.subtasks,
            Modalities: result.modalities,
            Formats: result.formats,
            SDK: result.sdk,
            'SDK version': result.sdk_version,
            'Entry file': result.app_file,
            State: result.runtime_stage,
            Hardware: result.hardware,
            App: link('app', result.app_url),
          }),
          fieldLine({
            'Base model relation': result.base_model_relation,
            'Base models': result.base_models,
            'Newer version': result.newer_version,
            'Training datasets': result.training_datasets,
            'Derived models': result.derived_model_counts?.map(
              ({ count, relation }) => `${relation} ${count}`,
            ),
            Models: result.models,
            Datasets: result.datasets,
          }),
          fieldLine({
            Languages: result.languages,
            'arXiv IDs': result.arxiv_ids,
            DOIs: result.dois,
          }),
        ),
        result.inference_providers &&
          group(
            'Inference providers',
            fieldLine({ Providers: result.inference_providers.length }),
            ...result.inference_providers.map(
              (entry) =>
                `- ${fieldLine({
                  Provider: entry.provider,
                  Status: entry.status,
                  Task: entry.task,
                  'Provider model ID': entry.provider_model_id,
                  Adapter: entry.adapter,
                })}`,
            ),
          ),
        group(
          'Tags',
          fieldLine({ Tags: result.tags }),
          fieldLine({ 'Card keys not shown': result.unlisted_card_keys }),
        ),
        result.security_scan &&
          group(
            'Security scan',
            fieldLine({
              'Scan complete': result.security_scan.scan_complete,
              'Flagged files': result.security_scan.flagged_files.length,
            }),
            ...result.security_scan.flagged_files.map(
              ({ level, path }) => `- ${fieldLine({ Path: path, Level: level })}`,
            ),
          ),
        result.evaluation_results &&
          group('Evaluation results', ...evaluationResultLines(result.evaluation_results)),
        result.leaderboard && group('Leaderboard', ...leaderboardLines(result.leaderboard)),
      ),
    },
  ],
});
