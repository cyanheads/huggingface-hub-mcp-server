/**
 * @fileoverview Benchmark scores on the Hub, read from either end: every result of one model, and the leaderboard of one benchmark dataset. Holds the response schemas, the domain types, and what turns one into the other.
 * @module services/huggingface-hub/evaluation
 */

import { z } from '@cyanheads/mcp-ts-core';
import { dropUndefined } from './normalize.js';
import { maybe, RevisionSchema } from './schemas.js';

/** Who a score is from also comes with profiles of people, which are left unread. */
const SourceSchema = maybe(z.object({ name: maybe(z.string()), url: maybe(z.string()) }));

/** One result file of a model that the Hub could read. */
const ScoredResultSchema = z.object({
  data: z.object({
    dataset: z.object({ id: z.string(), task_id: z.string(), revision: RevisionSchema }),
    value: z.number(),
    date: maybe(z.string()),
    notes: maybe(z.string()),
    source: SourceSchema,
  }),
  verified: maybe(z.boolean()),
  pullRequest: maybe(z.number()),
});

/** One that it could not, for which it gives the reason in place of a score. */
const UnreadableResultSchema = z.object({ error: z.string() });

/** `id` is required, so that an answer which is no model fails instead of reading as a model without results. The Hub leaves `evalResults` out when there are none. */
export const ModelEvaluationSchema = z.object({
  id: z.string(),
  evalResults: maybe(z.array(z.union([ScoredResultSchema, UnreadableResultSchema]))),
});
export type HubModelEvaluation = z.infer<typeof ModelEvaluationSchema>;

export const LeaderboardSchema = z.array(
  z.object({
    rank: z.number(),
    modelId: z.string(),
    value: z.number(),
    lower_is_better: maybe(z.boolean()),
    notes: maybe(z.string()),
    num_parameters: maybe(z.number()),
    pullRequest: maybe(z.number()),
    source: SourceSchema,
    verified: maybe(z.boolean()),
  }),
);
export type HubLeaderboard = z.infer<typeof LeaderboardSchema>;

/** A score and what its submitter says about it. */
export interface ScoreClaim {
  notes?: string;
  /** The pull request that adds the score, while it is open. */
  pull_request?: number;
  source_name?: string;
  source_url?: string;
  value: number;
  verified?: boolean;
}

export interface EvaluationResult extends ScoreClaim {
  /** ID of the benchmark dataset. */
  benchmark: string;
  /** Dataset revision named by the submitter for this score. */
  benchmark_revision?: string;
  /** ISO 8601, with or without a time. */
  date?: string;
  task: string;
}

/** Every result of a model, in the Hub's order. */
export interface ModelEvaluation {
  results: EvaluationResult[];
  /** Result files the Hub could not read, which have no score to give. */
  unreadableFiles: number;
}

export interface LeaderboardRow extends ScoreClaim {
  model_id: string;
  parameter_count?: number;
  rank: number;
}

/** Every result on one task of a benchmark, by rank. */
export interface Leaderboard {
  /** Absent when no row states it or two rows differ. */
  lowerIsBetter?: boolean;
  rows: LeaderboardRow[];
}

const toClaim = (
  score: Pick<HubLeaderboard[number], 'notes' | 'pullRequest' | 'source' | 'value' | 'verified'>,
) => ({
  value: score.value,
  verified: score.verified,
  pull_request: score.pullRequest,
  notes: score.notes,
  source_name: score.source?.name,
  source_url: score.source?.url,
});

export function toModelEvaluation({ evalResults = [] }: HubModelEvaluation): ModelEvaluation {
  const scored = evalResults.filter((entry) => 'data' in entry);
  return {
    results: scored.map(({ data, pullRequest, verified }) =>
      dropUndefined({
        benchmark: data.dataset.id,
        task: data.dataset.task_id,
        benchmark_revision: data.dataset.revision,
        date: data.date,
        ...toClaim({ ...data, pullRequest, verified }),
      }),
    ),
    unreadableFiles: evalResults.length - scored.length,
  };
}

export function toLeaderboard(rows: HubLeaderboard): Leaderboard {
  const directions = new Set(
    rows.map((row) => row.lower_is_better).filter((direction) => direction !== undefined),
  );
  const [lowerIsBetter] = directions.size === 1 ? directions : [];
  return dropUndefined({
    lowerIsBetter,
    rows: rows.map((row) =>
      dropUndefined({
        rank: row.rank,
        model_id: row.modelId,
        parameter_count: row.num_parameters,
        ...toClaim(row),
      }),
    ),
  });
}
