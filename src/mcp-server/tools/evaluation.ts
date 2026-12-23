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
import { type Fields, fieldLine, link } from './render.js';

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

/** Output fields of both reads. Each is present only when it was asked for and could be read. */
export const evaluationOutput = {
  evaluation_results: z
    .object({
      total_count: z.number().describe('All results of the model that have a score.'),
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
  evaluation_results: boolean;
  leaderboard_task?: string | undefined;
}

/** What the scores add to a result. */
interface Evaluation {
  fields?: EvaluationFields;
  /** Whether evaluation_limit left scores out. */
  isCut?: boolean;
  notice?: string | undefined;
}

const RETRY = 'Call hfhub_get_repo again to retry.';

/** The first `limit` items, and a notice for what a reader of them has to know. */
function firstOf<Item>(items: readonly Item[], limit: number) {
  const isCut = items.length > limit;
  const notice = joinNotices(
    isCut &&
      `${items.length - limit} of ${items.length} results are left out; set evaluation_limit to ${items.length} for all.`,
    items.length > 0 &&
      'Scores are claims that anyone can submit by pull request: before relying on one, check verified, pull_request, notes, and its source.',
  );
  return { isCut, notice, shown: items.slice(0, limit) };
}

async function readModelResults(limit: number, id: string, ctx: Context): Promise<Evaluation> {
  const evaluation = await readOptional(
    () => getHubService().getModelEvaluation(id, ctx),
    ctx.signal,
  );
  if (!evaluation) return { notice: `The evaluation results could not be read. ${RETRY}` };
  const { results, unreadableFiles } = evaluation;
  const { isCut, notice, shown } = firstOf(results, limit);
  return {
    isCut,
    fields: { evaluation_results: { total_count: results.length, results: shown } },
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
  { evaluation_limit: limit, leaderboard_task: task }: EvaluationInput,
  id: string,
  record: Promise<RepoRecord>,
  ctx: Context,
): Promise<Evaluation> {
  // Only an ID with a namespace leads to a leaderboard, so a former one without waits for the ID the record gives.
  const isLate = !id.includes('/');
  const current = isLate ? (await record).repo_id : id;
  const leaderboard = await readOptional(
    (signal) => getHubService().getLeaderboard(current, task, { ...ctx, signal }),
    ctx.signal,
    { budgetMs: isLate ? LATE_READ_BUDGET_MS : undefined },
  );
  if (!leaderboard) return { notice: `The leaderboard could not be read. ${RETRY}` };
  const { lowerIsBetter, rows } = leaderboard;
  const { isCut, notice, shown } = firstOf(rows, limit);
  return {
    isCut,
    fields: {
      leaderboard: {
        ...(task !== undefined && { task }),
        total_count: rows.length,
        ...(lowerIsBetter !== undefined && { lower_is_better: lowerIsBetter }),
        rows: shown,
      },
    },
    notice: rows.length > 0 ? notice : emptyLeaderboardNotice(await record, task),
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
  const { evaluation_limit: limit, evaluation_results: isAsked, leaderboard_task: task } = input;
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
  const results = isAsked ? await readModelResults(limit, id, ctx) : {};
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
  results,
  total_count,
}: NonNullable<EvaluationFields['evaluation_results']>): string[] => [
  fieldLine({ Results: total_count }),
  ...results.map(
    (result) =>
      `- ${fieldLine({
        Benchmark: result.benchmark,
        Task: result.task,
        Score: result.value,
        Date: result.date,
        ...claimFields(result),
      })}`,
  ),
];

/** The lines of a leaderboard. */
export const leaderboardLines = ({
  lower_is_better,
  rows,
  task,
  total_count,
}: NonNullable<EvaluationFields['leaderboard']>): string[] => [
  fieldLine({ Task: task, Results: total_count, 'Lower is better': lower_is_better }),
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
