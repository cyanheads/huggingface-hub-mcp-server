/**
 * @fileoverview hfhub_get_repo: one repository's record, with the Hub's security scan, benchmark scores, and a dataset's structure on request, and what a Space costs to run.
 * @module mcp-server/tools/definitions/get-repo.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { parseRepoId } from '@/services/huggingface-hub/identifiers.js';
import { isGated } from '@/services/huggingface-hub/normalize.js';
import { plainValue } from '@/services/huggingface-hub/plain-text.js';
import { HUB_LINK_CAP, type RepoRef } from '@/services/huggingface-hub/types.js';
import { countLimit } from '../count-limit.js';
import {
  configurationLines,
  readStructure,
  structureLines,
  structureOutput,
} from '../dataset-structure.js';
import {
  evaluationOutput,
  evaluationResultLines,
  leaderboardLines,
  readEvaluation,
} from '../evaluation.js';
import {
  languageFields,
  languagesCountOutput,
  linkFields,
  linkLimitsOutput,
  longListsNotice,
  RECORD_LIST_ITEMS,
  shortenConfigDetails,
  shortenLists,
  tagsBesideLanguages,
} from '../long-lists.js';
import { joinNotices } from '../notices.js';
import { readOptional } from '../optional-read.js';
import {
  activityFields,
  bytes,
  code,
  codeBlock,
  fieldLine,
  joinBlocks,
  joinLines,
  licenseField,
  link,
} from '../render.js';
import {
  activityOutput,
  blankToUndefined,
  downloadOutput,
  MAX_CHARS,
  optionalFlag,
  optionalNumber,
  optionalText,
  repoIdInput,
  repoOutput,
  repoTypeInput,
  wholeNumber,
} from '../schema-helpers.js';
import { hardwareLine, hardwareOutput, readHardware } from '../space-hardware.js';

/** A named group of field lines. Undefined when none of its fields has a value. */
function group(title: string, ...lines: readonly string[]): string | undefined {
  const body = joinLines(...lines);
  return body && `### ${title}\n${body}`;
}

export const getRepo = tool('hfhub_get_repo', {
  title: 'Get Hub repository',
  description:
    "Read one public model, dataset, or Space on the Hugging Face Hub: declared license and its link, main branch commit, Hub-reported storage, likes, papers, and tags. Models and datasets add gating, downloads, and languages. Models also add task, primary library, parameter counts, base models, a newer version the author names, training datasets, counts of derived models, and the hosted APIs that serve the model. Datasets also add tasks, row-count bucket, modalities, and formats. Spaces add configured SDK and version, entry file, runtime state, runtime error, reported commit, mounted volumes, app URL, linked models and datasets, and hardware with its specifications, price, and sleep time. Set security_scan to true to include files the Hub's malware and pickle scanners flagged, and evaluation_results to true for the benchmark scores of a model or the leaderboard of a benchmark dataset. For a dataset, set dataset_structure to true for its configurations, splits, and row counts, and config to one configuration for its columns and their types; both come from the Hub's dataset viewer. Languages, linked models, linked datasets, columns, and class labels can run to hundreds, so each shows its first 50 values unless full_lists is true. An old or re-cased ID resolves to the current one. Read the README with hfhub_read_card, a license or configuration file with hfhub_read_file, and list files with hfhub_list_files.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    repo_type: repoTypeInput,
    repo_id: repoIdInput,
    full_lists: optionalFlag(z.boolean().default(false)).describe(
      `Give languages, models, datasets, and config_details columns and class_labels (with their names) whole instead of their first ${RECORD_LIST_ITEMS} values. A list can hold thousands. For a Space it cannot go past the ${HUB_LINK_CAP} models and ${HUB_LINK_CAP} datasets the Hub gives.`,
    ),
    security_scan: optionalFlag(z.boolean().default(false)).describe(
      "Also read the Hub's malware and pickle scan of the current commit. Takes about a second more, so ask for it only when it matters.",
    ),
    evaluation_results: optionalFlag(z.boolean().default(false)).describe(
      'Also read benchmark scores: the results of a model, or the leaderboard of a benchmark dataset. Spaces have none.',
    ),
    evaluation_limit: countLimit(undefined, 25).describe(
      'Results or leaderboard rows to return. total_count says how many there are.',
    ),
    evaluation_offset: optionalNumber(wholeNumber(0).default(0)).describe(
      'Scores to skip. Pass next_offset from evaluation_results or leaderboard with the same request. This alone reads no scores. Tied scores can change order when the list refreshes. To compare across pages, omit evaluation_offset and set evaluation_limit to total_count. Check for a new next_offset.',
    ),
    leaderboard_task: optionalText(MAX_CHARS.filterValue, plainValue).describe(
      "Datasets only: the task whose leaderboard to read, exactly as the dataset's eval.yaml or a model's evaluation_results give it. Works without evaluation_results. Omit to let the Hub choose the task.",
    ),
    dataset_structure: optionalFlag(z.boolean().default(false)).describe(
      "Datasets only: also read the configurations (subsets) and splits with their row counts, and the columns when there is only one configuration. They come from the Hub's dataset viewer, which refuses gated datasets and cannot process every other one.",
    ),
    // Not rewritten as plain text, since the viewer takes a name only as it lists it.
    config: z
      .preprocess(blankToUndefined, z.string().max(MAX_CHARS.filterValue).optional())
      .describe(
        'Datasets only: one configuration whose splits, columns, and column types to read, named exactly as dataset_structure lists it, including case. Works without dataset_structure.',
      ),
    config_limit: countLimit(undefined, 25).describe(
      'Configurations to list with dataset_structure, and names of failed and of pending ones. total_count, failed_count, and pending_count say how many there are.',
    ),
    config_offset: optionalNumber(wholeNumber(0).default(0)).describe(
      'With dataset_structure, skip this many entries in each of configurations, failed, and pending. Pass its next_offset to continue. The lists can change between reads. Does not affect config_details.',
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
        'Hub-reported storage in bytes. It can omit regular Git files, be zero on a populated repository or exceed the size of one revision. For one revision, see folder_bytes from hfhub_list_files at the root.',
      ),
    task: z.string().optional().describe('Primary task of the model.'),
    library: z.string().optional().describe('Primary library, when the Hub reports it.'),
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
    size_category: z
      .string()
      .optional()
      .describe(
        'Bucket for the number of rows in the dataset. dataset_structure reads the row counts.',
      ),
    main_branch_bytes: z
      .number()
      .optional()
      .describe("Size of the files on the dataset's main branch."),
    sdk: z.string().optional().describe('Configured SDK, when the Hub reports it.'),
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
    runtime_commit: z
      .string()
      .optional()
      .describe(
        'Commit reported by the Space runtime, even when stopped. It can differ from commit, the head of main.',
      ),
    runtime_error: z
      .string()
      .optional()
      .describe(
        'Error message reported by the Space runtime, when present, in any runtime_stage (such as CONFIG_ERROR, RUNTIME_ERROR, BUILD_ERROR, PAUSED, or RUNNING). Terminal escape sequences are stripped and line endings normalized to LF.',
      ),
    volumes: z
      .array(
        z
          .object({
            type: z
              .string()
              .describe('Kind of mounted storage, such as bucket, model, or dataset.'),
            source: z
              .string()
              .describe('Hub identifier of the mounted bucket or repository, such as owner/name.'),
            mount_path: z
              .string()
              .describe('Path inside the Space container where the volume is mounted.'),
            read_only: z
              .boolean()
              .optional()
              .describe('Whether the volume is mounted read-only, when the Hub reports it.'),
            revision: z
              .string()
              .optional()
              .describe('Pinned revision of a mounted model or dataset repository, when set.'),
          })
          .describe('One mounted storage volume.'),
      )
      .optional()
      .describe(
        'Storage volumes mounted into the Space at runtime, when the Space mounts external buckets or repositories. Absent when none is mounted.',
      ),
    hardware: z.string().optional().describe('Hardware the Space is set to run on.'),
    ...hardwareOutput,
    app_url: z.string().optional().describe('Address the Space is served at.'),
    models: z
      .array(z.string())
      .optional()
      .describe(
        `IDs of the models the Space links, the first ${RECORD_LIST_ITEMS} unless full_lists is true.`,
      ),
    datasets: z
      .array(z.string())
      .optional()
      .describe(
        `IDs of the datasets the Space links, the first ${RECORD_LIST_ITEMS} unless full_lists is true.`,
      ),
    ...linkLimitsOutput,
    languages: z
      .array(z.string())
      .optional()
      .describe(
        `Language codes of a model or dataset, the first ${RECORD_LIST_ITEMS} unless full_lists is true. Empty when none is declared.`,
      ),
    ...languagesCountOutput,
    arxiv_ids: z.array(z.string()).describe('arXiv IDs of the papers it is tagged with.'),
    dois: z.array(z.string()).describe('DOIs it is tagged with.'),
    tags: z
      .array(z.string())
      .describe(
        'Every tag, unmodified, except those that repeat languages: language:xx, and the bare code on a model.',
      ),
    unlisted_card_keys: z
      .array(z.string())
      .describe(
        'Keys of the README metadata block that no field here and no tag shows, models or datasets among them when the card declares more than the Hub gives. Read their values in section 0 of hfhub_read_card.',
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
    ...structureOutput,
  }),
  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when evaluation_results, leaderboard, or dataset_structure has a next_offset. Absent otherwise.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'What a missing or custom license, gating, a newer version or a different Space runtime commit means for the next step. Explains which lists may be cut, how to interpret scores and row counts, what was omitted and why, and when a requested detail or hardware price was unavailable.',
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
    const [record, scan, evaluation, hardware, structure] = await Promise.all([
      recordRead,
      input.security_scan
        ? readOptional(() => service.getSecurityScan(repo, ctx), ctx.signal)
        : undefined,
      readEvaluation(input, repo, recordRead, ctx),
      readHardware(recordRead, ctx),
      readStructure(input, repo.type, recordRead, ctx),
    ]);

    const shown = input.full_lists ? record : shortenLists(record, RECORD_LIST_ITEMS);
    const configDetails = structure.fields?.config_details;
    const shownDetails =
      configDetails && !input.full_lists
        ? shortenConfigDetails(configDetails, RECORD_LIST_ITEMS)
        : undefined;
    const notice = joinNotices(
      record.licenses.length === 0 &&
        'The author declared no license. The README may state terms in prose: read it with hfhub_read_card.',
      record.licenses.includes('other') &&
        `The license is "other": the terms are the author's own. See license_name and license_link, and read a license file in this repository with hfhub_read_file.`,
      isGated(record.gated) &&
        'This repository is gated. Its metadata, README, and file list are readable here; its other files and its branches and tags are not, and need approval on huggingface.co.',
      record.commit !== undefined &&
        record.runtime_commit !== undefined &&
        record.commit !== record.runtime_commit &&
        'The Space runtime reports a different commit from main. Card metadata here describes main. To inspect the reported build where accessible, pass runtime_commit as revision to hfhub_read_card, hfhub_list_files or hfhub_read_file.',
      longListsNotice(shown, shownDetails?.shortened),
      input.security_scan &&
        scan === undefined &&
        'The security scan could not be read. Call hfhub_get_repo again to retry.',
      evaluation.notice,
      input.evaluation_offset > 0 &&
        !(input.evaluation_results && repo.type !== 'space') &&
        !(input.leaderboard_task !== undefined && repo.type === 'dataset') &&
        'evaluation_offset was ignored. Request scores with evaluation_results on a model or dataset, or leaderboard_task on a dataset.',
      hardware.notice,
      structure.notice,
      input.config_offset > 0 &&
        !(input.dataset_structure && repo.type === 'dataset') &&
        'config_offset was ignored. Set dataset_structure to true on a dataset to page its configurations.',
      // Last, because the fragments before it speak of this repository and this one names another.
      record.newer_version !== undefined &&
        `The author names ${escapeMarkdownInline(record.newer_version)} as a newer version of this model. To see whether another follows it, call hfhub_get_repo with that ID.`,
    );
    if (notice) ctx.enrich.notice(notice);
    if (
      evaluation.fields?.evaluation_results?.next_offset !== undefined ||
      evaluation.fields?.leaderboard?.next_offset !== undefined ||
      structure.fields?.dataset_structure?.next_offset !== undefined
    )
      ctx.enrich({ truncated: true });

    return {
      ...shown,
      tags: tagsBesideLanguages(record),
      ...(scan && { security_scan: scan }),
      ...evaluation.fields,
      ...hardware.fields,
      ...structure.fields,
      ...(shownDetails && { config_details: shownDetails.details }),
    };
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
            'Hub-reported storage': bytes(result.stored_bytes_all_revisions),
          }),
          fieldLine(activityFields(result)),
        ),
        group(
          'Lineage and structure',
          fieldLine({
            Task: result.task,
            'Primary library': result.library,
            'GGUF architecture': result.gguf?.architecture,
            'GGUF context length': result.gguf?.context_length,
            Tasks: result.tasks,
            Subtasks: result.subtasks,
            Modalities: result.modalities,
            Formats: result.formats,
            'Configured SDK': result.sdk,
            'SDK version': result.sdk_version,
            'Entry file': result.app_file,
            State: result.runtime_stage,
            'Runtime commit': code(result.runtime_commit),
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
            ...linkFields(result),
          }),
          fieldLine({
            ...languageFields(result),
            'arXiv IDs': result.arxiv_ids,
            DOIs: result.dois,
          }),
        ),
        group('Hardware and billing', hardwareLine(result)),
        result.runtime_error !== undefined
          ? group('Runtime error', codeBlock(result.runtime_error))
          : undefined,
        result.volumes &&
          group(
            'Volumes',
            fieldLine({ Volumes: result.volumes.length }),
            ...result.volumes.map(
              (volume) =>
                `- ${fieldLine({
                  Type: volume.type,
                  Source: volume.source,
                  'Mount path': volume.mount_path,
                  'Read-only': volume.read_only,
                  Revision: code(volume.revision),
                })}`,
            ),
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
        result.dataset_structure &&
          group('Dataset structure', ...structureLines(result.dataset_structure)),
        result.config_details &&
          group('Configuration details', ...configurationLines(result.config_details)),
      ),
    },
  ],
});
