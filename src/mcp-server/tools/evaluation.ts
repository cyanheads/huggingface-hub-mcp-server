/**
 * @fileoverview The benchmark scores hfhub_get_repo adds on request: which of the two reads a repository gets, their output fields, what the notice says about them, and how they are shown.
 * @module mcp-server/tools/evaluation
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getHubService } from '@/services/huggingface-hub/hub-service.js';
import { isGated } from '@/services/huggingface-hub/normalize.js';
import type { RepoRecord, RepoRef } from '@/services/huggingface-hub/types.js';
import { joinNotices } from './notices.js';
import { LATE_READ_BUDGET_MS, readOptional } from './optional-read.js';
import { code, type Fields, fieldLine, link } from './render.js';

/** The tag of the datasets that have a leaderboard. */
const BENCHMARK_TAG = 'benchmark:official';

/** Output fields of a score, whichever end it is read from. */
const claimOutput = {
  value: z.number().describe('The score, on the scale the benchmark uses.'),
  verified: z
    .boolean()
    .optional()
    .describe('Whether the run took place in Hugging Face Jobs. Absent when the Hub does not say.'),
  pull_request: z
    .number()
    .optional()
    .describe('Number of the pull request on the model that adds this score, while it is open.'),
  notes: z.string().optional().describe('What the submitter says about the run and its setup.'),
  source_name: z.string().optional().describe('Name of the source the submitter gives.'),
  source_url: z.string().optional().describe('Address of that source.'),
} satisfies Record<string, z.ZodType>;

const pageOutput = {
  offset: z.number().describe('Requested zero-based position in the results.'),
  next_offset: z
    .number()
    .optional()
    .describe('Pass as evaluation_offset for the next page, when present.'),
};

/** Output fields of both reads. Each is present only when it was asked for and could be read. */
export const evaluationOutput = {
  evaluation_results: z
    .object({
      total_count: z.number().describe('All results of the model that have a score.'),
      ...pageOutput,
      results: z
        .array(
          z
            .object({
              benchmark: z
                .string()
                .describe('Dataset ID of the benchmark. Not every one has a leaderboard.'),
              task: z
                .string()
                .describe('Task of the benchmark. Pass it as leaderboard_task with that dataset.'),
              benchmark_revision: z
                .string()
                .optional()
                .describe(
                  "The submitter's dataset revision for this score. Where accessible, pass it as revision with benchmark as the dataset repo_id to hfhub_read_card, hfhub_list_files or hfhub_read_file for eval.yaml.",
                ),
              date: z.string().optional().describe('Date of the result (ISO 8601).'),
              ...claimOutput,
            })
            .describe('One score.'),
        )
        .describe("Results in the Hub's order, up to evaluation_limit."),
    })
    .optional()
    .describe(
      "The model's scores on benchmarks, when evaluation_results was true and they could be read. The Hub does not say here whether a lower score is better. Scores the README states under model-index are not included: read them in section 0 of hfhub_read_card.",
    ),
  leaderboard: z
    .object({
      task: z
        .string()
        .optional()
        .describe('The leaderboard_task given. Absent when the Hub chose, since it names none.'),
      total_count: z.number().describe('All results on this leaderboard.'),
      ...pageOutput,
      lower_is_better: z
        .boolean()
        .optional()
        .describe('Whether rank 1 is the lowest score. Absent when the Hub does not say.'),
      rows: z
        .array(
          z
            .object({
              rank: z.number().describe('Place on the leaderboard, 1 being the best.'),
              model_id: z
                .string()
                .describe('Model ID. A model can hold several rows, one for each setup.'),
              parameter_count: z.number().optional().describe('Parameters of the model.'),
              ...claimOutput,
            })
            .describe('One score.'),
        )
        .describe('Results by rank, up to evaluation_limit.'),
    })
    .optional()
    .describe(
      "One task's results on a benchmark dataset, when they were asked for and could be read. Derived models are included, so ranks can differ from the Hub's page, which can leave them out.",
    ),
} satisfies Record<string, z.ZodType>;

type EvaluationFields = z.infer<z.ZodObject<typeof evaluationOutput>>;

/** The inputs of hfhub_get_repo that ask for scores. */
interface EvaluationInput {
  evaluation_limit: number;
  evaluation_offset: number;
  evaluation_results: boolean;
  leaderboard_task?: string | undefined;
}

/** What the scores add to a result. */
interface Evaluation {
  fields?: EvaluationFields;
  notice?: string | undefined;
}

const RETRY = 'Call hfhub_get_repo again to retry.';

/** Page the scores after unreadable files have been excluded and ranks established. */
function scorePage<Item>(
  items: readonly Item[],
  { evaluation_limit, evaluation_offset: offset }: EvaluationInput,
) {
  const end = offset + evaluation_limit;
  const page = {
    total_count: items.length,
    offset,
    ...(end < items.length && { next_offset: end }),
  };
  const notice = joinNotices(
    end < items.length &&
      `${items.length - end} of ${items.length} results remain. Set evaluation_offset to ${end} for the next page.`,
    offset > 0 &&
      offset >= items.length &&
      `evaluation_offset ${offset} is outside the ${items.length} results. Set evaluation_offset to 0 to start again.`,
    offset < items.length &&
      'Scores are claims that anyone can submit by pull request: before relying on one, check verified, pull_request, notes, and its source.',
  );
  return { page, notice, shown: items.slice(offset, end) };
}

async function readModelResults(
  input: EvaluationInput,
  id: string,
  ctx: Context,
): Promise<Evaluation> {
  const evaluation = await readOptional(
    () => getHubService().getModelEvaluation(id, ctx),
    ctx.signal,
  );
  if (!evaluation) return { notice: `The evaluation results could not be read. ${RETRY}` };
  const { results, unreadableFiles } = evaluation;
  const { page, notice, shown } = scorePage(results, input);
  return {
    fields: { evaluation_results: { ...page, results: shown } },
    notice: joinNotices(
      notice,
      unreadableFiles > 0 &&
        `The Hub could not read ${unreadableFiles} of this model's result files. Scores in them are left out.`,
    ),
  };
}

/** Why a leaderboard is empty, as far as the dataset's record and the task that was asked for can tell. */
function emptyLeaderboardNotice({ gated, tags }: RepoRecord, task: string | undefined): string {
  if (!tags.includes(BENCHMARK_TAG)) {
    return `The Hub returned no results, and this dataset is not tagged ${BENCHMARK_TAG}, as the datasets with a leaderboard are. Find those with hfhub_search_datasets and that tag in tags.`;
  }
  const reason =
    task === undefined
      ? 'The leaderboard has no result for the task the Hub chose. Another task may have some: pass its ID as leaderboard_task.'
      : `The leaderboard has no result for the task "${escapeMarkdownInline(task)}".`;
  // The files of a gated dataset are out of reach here.
  const fileHint = isGated(gated) ? '' : "the dataset's eval.yaml with hfhub_read_file, or in ";
  return `${reason} Task IDs must match exactly. Look for them in ${fileHint}task of a model's evaluation_results.`;
}

async function readLeaderboard(
  input: EvaluationInput,
  id: string,
  record: Promise<RepoRecord>,
  ctx: Context,
): Promise<Evaluation> {
  // Only an ID with a namespace leads to a leaderboard, so a former one without waits for the ID the record gives.
  const isLate = !id.includes('/');
  const task = input.leaderboard_task;
  const current = isLate ? (await record).repo_id : id;
  const leaderboard = await readOptional(
    (signal) => getHubService().getLeaderboard(current, task, { ...ctx, signal }),
    ctx.signal,
    { budgetMs: isLate ? LATE_READ_BUDGET_MS : undefined },
  );
  if (!leaderboard) return { notice: `The leaderboard could not be read. ${RETRY}` };
  const { lowerIsBetter, rows } = leaderboard;
  const { page, notice, shown } = scorePage(rows, input);
  return {
    fields: {
      leaderboard: {
        ...(task !== undefined && { task }),
        ...page,
        ...(lowerIsBetter !== undefined && { lower_is_better: lowerIsBetter }),
        rows: shown,
      },
    },
    notice: joinNotices(notice, rows.length === 0 && emptyLeaderboardNotice(await record, task)),
  };
}

/**
 * Reads the scores a call asks for: a model's results, or a dataset's leaderboard. Sends nothing when none are asked for, and nothing for a Space.
 *
 * @param record - The repository's own read, under way. Its failure is the caller's to report.
 */
export async function readEvaluation(
  input: EvaluationInput,
  { id, type }: RepoRef,
  record: Promise<RepoRecord>,
  ctx: Context,
): Promise<Evaluation> {
  const { evaluation_results: isAsked, leaderboard_task: task } = input;
  if (type === 'dataset') {
    return isAsked || task !== undefined ? await readLeaderboard(input, id, record, ctx) : {};
  }
  const taskIgnored =
    task !== undefined && 'leaderboard_task applies to datasets only, so it was ignored.';
  if (type === 'space') {
    return {
      notice: joinNotices(
        isAsked && 'Spaces have no evaluation results, so evaluation_results was ignored.',
        taskIgnored,
      ),
    };
  }
  const results = isAsked ? await readModelResults(input, id, ctx) : {};
  return { ...results, notice: joinNotices(results.notice, taskIgnored) };
}

const claimFields = (claim: z.infer<z.ZodObject<typeof claimOutput>>): Fields => ({
  Verified: claim.verified,
  'Pull request': claim.pull_request,
  Source: claim.source_name,
  'Source link': link('source', claim.source_url),
  Notes: claim.notes,
});

/** The lines of a model's results. */
export const evaluationResultLines = ({
  offset,
  next_offset,
  results,
  total_count,
}: NonNullable<EvaluationFields['evaluation_results']>): string[] => [
  fieldLine({ Results: total_count, Offset: offset, 'Next offset': next_offset }),
  ...results.map(
    (result) =>
      `- ${fieldLine({
        Benchmark: result.benchmark,
        Task: result.task,
        'Benchmark revision': code(result.benchmark_revision),
        Score: result.value,
        Date: result.date,
        ...claimFields(result),
      })}`,
  ),
];

/** The lines of a leaderboard. */
export const leaderboardLines = ({
  offset,
  next_offset,
  lower_is_better,
  rows,
  task,
  total_count,
}: NonNullable<EvaluationFields['leaderboard']>): string[] => [
  fieldLine({
    Task: task,
    Results: total_count,
    'Lower is better': lower_is_better,
    Offset: offset,
    'Next offset': next_offset,
  }),
  ...rows.map(
    (row) =>
      `- ${fieldLine({
        Rank: row.rank,
        Model: row.model_id,
        Score: row.value,
        Parameters: row.parameter_count,
        ...claimFields(row),
      })}`,
  ),
];
