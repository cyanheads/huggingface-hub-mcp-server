/**
 * @fileoverview hfhub_search_models: one page of public models, filtered and ranked by the Hub.
 * @module mcp-server/tools/definitions/search-models.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { isNamespace, parseArxivId, parseRepoId } from '@/services/huggingface-hub/identifiers.js';
import { hasLetterOrDigit, plainWords } from '@/services/huggingface-hub/plain-text.js';
import {
  BASE_MODEL_RELATIONS,
  MODEL_SORTS,
  type ModelSearch,
  type VocabularyKind,
} from '@/services/huggingface-hub/types.js';
import { fold } from '@/services/huggingface-hub/vocabulary.js';
import { applyCountLimit, countLimit, HUB_PAGE_CAP } from '../count-limit.js';
import { hubCursor } from '../cursor.js';
import { checkNames, resolveBaseModel } from '../name-checks.js';
import { listFilters, searchEnrichment, searchNotice, searchTrailer } from '../notices.js';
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
  arxivIdInput,
  authorInput,
  cursorInput,
  downloadOutput,
  foldEnum,
  gatedInput,
  languageInput,
  licenseInput,
  MAX_CHARS,
  optionalNumber,
  optionalText,
  queryInput,
  searchCursorOutput,
  tagsInput,
  wholeNumber,
} from '../schema-helpers.js';

const TOOL = 'hfhub_search_models';

/** Longest `inference_provider`. The names of every provider the Hub knows come to 376 characters. */
const MAX_PROVIDERS_CHARS = 600;

/**
 * Reads provider names in the Hub's own form: lowercase, with hyphens, joined by commas. `all` stands alone, since it covers every other name and the Hub refuses it beside one. Empty when the text holds no name.
 */
function toProviders(text: string): string {
  const names = text
    .split(',')
    .map((name) => fold(plainWords(name)))
    .filter(Boolean);
  return names.includes('all') ? 'all' : [...new Set(names)].join(',');
}

export const searchModels = tool(TOOL, {
  title: 'Search Hub models',
  description:
    "Search public models on the Hugging Face Hub by task, library tag, language, license, author, base model, training dataset, paper, parameter count, gating, or the hosted API that serves them, and rank them by downloads, likes, trend, or date. Filters combine with AND. The query matches words in repository IDs, not model card text. Each row gives the model's task, primary library, declared license, gating, parameter count, base model, live inference providers, downloads, and likes. The Hub reports no match total; next_cursor can lead to an empty page. Get exact task, library, license, and language values from hfhub_lookup_vocabulary, and open one model with hfhub_get_repo, which also says when the author names a newer version.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    query: queryInput,
    author: authorInput,
    task: optionalText(MAX_CHARS.filterValue).describe(
      'Primary task, such as automatic-speech-recognition. The pipeline_tag: prefix is optional.',
    ),
    library: optionalText(MAX_CHARS.filterValue).describe(
      "Library tag, such as transformers or library:diffusers. The primary library can differ. The Hub's list is partial, so an unlisted tag can still match.",
    ),
    language: languageInput,
    license: licenseInput,
    base_model: optionalText(MAX_CHARS.id).describe(
      'ID of a parent model. Returns the models derived from it. A former ID is read as the current one, which appliedFilters shows. notice says when that could not be checked, and how to list models linked to the former ID alone.',
    ),
    base_model_relation: z
      .preprocess(foldEnum(BASE_MODEL_RELATIONS), z.enum(BASE_MODEL_RELATIONS).optional())
      .describe(
        'How the models derive from base_model, which must be set too. The Hub can label a fine-tune as quantized, so omit it for a complete list.',
      ),
    trained_on_dataset: optionalText(MAX_CHARS.id).describe(
      'ID of a dataset the author lists as training data. Matches only the spelling the author typed: squad and rajpurkar/squad find different models.',
    ),
    arxiv_id: arxivIdInput,
    min_parameters: optionalNumber(wholeNumber(0).optional()).describe(
      'Fewest parameters, as a whole number: 7000000000 for 7 billion. The Hub counts a GGUF repository by one of its files, which can be a small add-on, so a large model can be left out.',
    ),
    max_parameters: optionalNumber(wholeNumber(0).optional()).describe(
      'Most parameters, as a whole number: 7000000000 for 7 billion. The Hub counts a GGUF repository by one of its files, which can be a small add-on, so much larger models can match.',
    ),
    gated: gatedInput,
    inference_provider: optionalText(MAX_PROVIDERS_CHARS).describe(
      'Hosted API that must serve the model now, such as deepinfra or cerebras. Join several with commas to match any of them, or pass all for any provider. An unknown name fails with the names there are.',
    ),
    tags: tagsInput.describe(
      'Other tags a model must carry, up to 10, each exactly as a record shows it, such as gguf, custom_code, or region:us. A record gives its languages apart from its tags: pass one as language, and any more here as bare codes, such as fr.',
    ),
    sort: z
      .preprocess(foldEnum(MODEL_SORTS), z.enum(MODEL_SORTS).default('downloads'))
      .describe(
        'Sort order, always descending: downloads (last 30 days), likes, trending, created, or modified.',
      ),
    limit: countLimit(HUB_PAGE_CAP, 25).describe(
      `Models to return per page, at most ${HUB_PAGE_CAP}.`,
    ),
    cursor: cursorInput,
  }),
  output: z.object({
    models: z
      .array(
        z
          .object({
            repo_id: z.string().describe('Model ID. Pass it to the other tools as repo_id.'),
            task: z.string().optional().describe('Primary task. Absent when the model has none.'),
            library: z.string().optional().describe('Primary library, when the Hub reports it.'),
            parameter_count: z
              .number()
              .optional()
              .describe(
                'Parameters, read from safetensors file headers. Absent for repositories without such files, GGUF ones included, and low when a repository holds part of the weights.',
              ),
            base_model_relation: z
              .string()
              .optional()
              .describe('How the model derives from base_models.'),
            base_models: z
              .array(z.string())
              .optional()
              .describe('IDs of the models it derives from.'),
            live_providers: z
              .array(z.string())
              .optional()
              .describe(
                'Hosted APIs that serve the model now, by the names inference_provider takes. Empty when none does, and absent when the Hub does not say. It can change without a new commit, and a search by provider can lag behind it. hfhub_get_repo adds the status and task of each provider.',
              ),
            ...downloadOutput,
            ...activityOutput,
          })
          .describe('One model.'),
      )
      .describe('Models on this page, in sort order.'),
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
        'Pass a word from the repository ID as query, or omit query to search with the other filters alone, then call hfhub_search_models again.',
    },
    {
      reason: 'invalid_repo_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'base_model or trained_on_dataset is not a Hub ID',
      recovery:
        'Pass base_model as hfhub_search_models returns repo_id, and trained_on_dataset as hfhub_search_datasets returns it.',
    },
    {
      reason: 'invalid_arxiv_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'arxiv_id is not in the form 2401.12345',
      recovery:
        'Pass arxiv_id as four digits, a dot, and four or five digits, such as 2401.12345, then call hfhub_search_models again.',
    },
    {
      reason: 'missing_base_model',
      code: JsonRpcErrorCode.ValidationError,
      when: 'base_model_relation was sent without base_model',
      recovery:
        "Add base_model with the parent model's ID, or drop base_model_relation, then call hfhub_search_models again.",
    },
    {
      reason: 'invalid_parameter_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'min_parameters is greater than max_parameters',
      recovery: 'Set min_parameters at or below max_parameters and call hfhub_search_models again.',
    },
    {
      reason: 'unknown_inference_provider',
      code: JsonRpcErrorCode.ValidationError,
      when: 'inference_provider holds a name the Hub does not know, or none at all',
      recovery:
        'Call hfhub_search_models again with a provider name from the message. If it lists none, pass all as inference_provider and read the names in live_providers.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed, came from another call, or was refused by the Hub',
      recovery:
        'Repeat hfhub_search_models with the same arguments that returned this cursor, or omit cursor to start from the first page.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "The Hub answered 429, or this server's shared quota is spent for the current window",
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Wait the number of seconds in retryAfter, then call hfhub_search_models again with the same arguments.',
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
    if (input.base_model_relation !== undefined && input.base_model === undefined) {
      throw ctx.fail(
        'missing_base_model',
        `base_model_relation ${input.base_model_relation} needs a base_model.`,
      );
    }
    const baseModel =
      input.base_model === undefined ? undefined : parseRepoId('model', input.base_model);
    if (baseModel?.ok === false) {
      throw ctx.fail('invalid_repo_id', `base_model must be a model ID: ${baseModel.message}`);
    }
    const trainedOn =
      input.trained_on_dataset === undefined
        ? undefined
        : parseRepoId('dataset', input.trained_on_dataset);
    if (trainedOn?.ok === false) {
      throw ctx.fail(
        'invalid_repo_id',
        `trained_on_dataset must be a dataset ID: ${trainedOn.message}`,
      );
    }
    const arxivId = input.arxiv_id === undefined ? undefined : parseArxivId(input.arxiv_id);
    if (arxivId?.ok === false) throw ctx.fail('invalid_arxiv_id', arxivId.message);
    const { max_parameters: maxParameters, min_parameters: minParameters } = input;
    if (
      minParameters !== undefined &&
      maxParameters !== undefined &&
      minParameters > maxParameters
    ) {
      throw ctx.fail(
        'invalid_parameter_range',
        `min_parameters ${minParameters} is greater than max_parameters ${maxParameters}.`,
      );
    }
    const inferenceProvider =
      input.inference_provider === undefined ? undefined : toProviders(input.inference_provider);
    if (inferenceProvider === '') {
      throw ctx.fail(
        'unknown_inference_provider',
        `inference_provider "${input.inference_provider}" holds no provider name.`,
      );
    }

    const service = getHubService();
    const resolve = (kind: VocabularyKind, value: string | undefined) =>
      value === undefined ? undefined : service.resolveFilterValue('model', kind, value, ctx);
    const isFirstPage = input.cursor === undefined;
    const [parent, task, library, language, license] = await Promise.all([
      baseModel && isFirstPage ? resolveBaseModel(baseModel.value, ctx) : undefined,
      resolve('task', input.task),
      resolve('library', input.library),
      resolve('language', input.language),
      resolve('license', input.license),
    ]);

    /** The search by one spelling of `base_model`, and where the caller's cursor continues it. */
    const searchBy = (baseModelId: string | undefined) => {
      const search = {
        query: input.query,
        author: input.author,
        task: task?.value,
        library: library?.value,
        language: language?.value,
        license: license?.value,
        baseModel: baseModelId,
        baseModelRelation: input.base_model_relation,
        trainedOnDataset: trainedOn?.value,
        arxivId: arxivId?.value,
        minParameters,
        maxParameters,
        gated: input.gated,
        inferenceProvider,
        tags: input.tags,
        sort: input.sort,
      } satisfies Omit<ModelSearch, 'hubCursor' | 'limit'>;
      const cursors = hubCursor(TOOL, search);
      return { cursors, search, start: cursors.read(input.cursor) };
    };
    let { cursors, search, start } = searchBy(
      parent?.status === 'other' ? parent.current : baseModel?.value,
    );
    if (!start.ok && baseModel) {
      // A list continues by the ID its first page was searched by. When that is not the one given, it is the current one. A failed lookup fails the call here, since a page by any other ID belongs to another list.
      const check = await resolveBaseModel(baseModel.value, ctx);
      if (check.status === 'unchecked') {
        throw serviceUnavailable(
          'The current ID of base_model could not be read, and this cursor may belong to the list by that ID. Call hfhub_search_models again with the same arguments.',
        );
      }
      if (check.status === 'other') ({ cursors, search, start } = searchBy(check.current));
    }
    const appliedFilters = listFilters({
      query: search.query,
      author: search.author,
      task: search.task,
      library: search.library,
      language: search.language,
      license: search.license,
      base_model: search.baseModel,
      base_model_relation: search.baseModelRelation,
      trained_on_dataset: search.trainedOnDataset,
      arxiv_id: search.arxivId,
      min_parameters: search.minParameters,
      max_parameters: search.maxParameters,
      gated: search.gated,
      inference_provider: search.inferenceProvider,
      tags: search.tags,
    });
    ctx.enrich({ appliedFilters });
    if (!start.ok) throw ctx.fail('invalid_cursor', start.message);

    const limit = applyCountLimit(input.limit, HUB_PAGE_CAP, TOOL);
    const page = await service.searchModels(
      { ...search, limit: limit.applied, hubCursor: start.value },
      ctx,
    );
    const names = await checkNames(
      { author: search.author, trained_on_dataset: search.trainedOnDataset },
      { cursor: input.cursor, page },
      ctx,
    );
    const notice = searchNotice({
      noun: 'models',
      input,
      appliedFilters,
      limitNotice: limit.notice,
      names: { ...names, base_model: parent },
      page,
      resolved: [task, library, language, license].filter((filter) => filter !== undefined),
    });
    if (notice) ctx.enrich.notice(notice);

    return {
      models: page.rows,
      ...(page.hubCursor !== undefined && { next_cursor: cursors.write(page.hubCursor) }),
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: joinBlocks(
        fieldLine({ 'Models on this page': result.models.length }),
        ...result.models.map((model) =>
          joinLines(
            `### ${escapeMarkdownInline(model.repo_id)}`,
            fieldLine({
              Task: model.task,
              'Primary library': model.library,
              License: licenseField(model.licenses),
              Gated: model.gated,
              Parameters: model.parameter_count,
            }),
            fieldLine({
              'Base model relation': model.base_model_relation,
              'Base models': model.base_models,
            }),
            fieldLine({ 'Live providers': model.live_providers }),
            fieldLine(activityFields(model)),
          ),
        ),
        nextPageLine(result.next_cursor),
      ),
    },
  ],
});
