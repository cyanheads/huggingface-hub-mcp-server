/**
 * @fileoverview What `content[]` must show for the benchmark scores of a repository, and a reader of what it does show.
 * @module tests/helpers/evaluation-content
 */

import type { z } from '@cyanheads/mcp-ts-core';
import type { evaluationOutput } from '@/mcp-server/tools/evaluation.js';
import { type MarkdownLine, type ShownFields, shownAs } from './tool-harness.js';

type EvaluationFields = z.infer<z.ZodObject<typeof evaluationOutput>>;

const CLAIM_LABELS = {
  value: 'Score',
  verified: 'Verified',
  pull_request: 'Pull request',
  notes: 'Notes',
  source_name: 'Source',
  source_url: 'Source link',
};
const RESULT_LABELS = {
  benchmark: 'Benchmark',
  task: 'Task',
  benchmark_revision: 'Benchmark revision',
  date: 'Date',
  ...CLAIM_LABELS,
};
const ROW_LABELS = {
  rank: 'Rank',
  model_id: 'Model',
  parameter_count: 'Parameters',
  ...CLAIM_LABELS,
};
const PAGE_LABELS = {
  offset: 'Offset',
  next_offset: 'Next offset',
  total_count: 'Results',
};
const LEADERBOARD_LABELS = {
  ...PAGE_LABELS,
  task: 'Task',
  lower_is_better: 'Lower is better',
};

/** One group of scores: the fields that open it, and those of each score. */
export interface ShownScores {
  fields: ShownFields;
  rows: ShownFields[];
}

const ofScore = (score: { source_url?: string | undefined }, labels: Record<string, string>) => {
  const { source_url } = score;
  // Only a web address is a link; anything else is text.
  const isText = source_url !== undefined && !/^https?:\/\//.test(source_url);
  return shownAs({ ...score, ...(isText && { source_url: `source (${source_url})` }) }, labels);
};

/** The groups the scores of a result must have in `content[]`, by heading. */
export function shownScores(data: EvaluationFields): Record<string, ShownScores> {
  const { evaluation_results, leaderboard } = data;
  const groups: Record<string, ShownScores> = {};
  if (evaluation_results) {
    const { results, ...fields } = evaluation_results;
    groups['Evaluation results'] = {
      fields: shownAs(fields, PAGE_LABELS),
      rows: results.map((result) => ofScore(result, RESULT_LABELS)),
    };
  }
  if (leaderboard) {
    const { rows, ...fields } = leaderboard;
    groups.Leaderboard = {
      fields: shownAs(fields, LEADERBOARD_LABELS),
      rows: rows.map((row) => ofScore(row, ROW_LABELS)),
    };
  }
  return groups;
}

/** Takes the groups of scores out of the lines of a `content[]`. */
export function takeScores(lines: readonly MarkdownLine[]): {
  rest: MarkdownLine[];
  scores: Record<string, ShownScores>;
} {
  const rest: MarkdownLine[] = [];
  const scores: Record<string, ShownScores> = {};
  let current: ShownScores | undefined;
  for (const line of lines) {
    if (line.kind === 'heading') {
      const isScores = line.text === 'Evaluation results' || line.text === 'Leaderboard';
      current = isScores ? { fields: {}, rows: [] } : undefined;
      if (current) {
        scores[line.text] = current;
        continue;
      }
    }
    if (!current) rest.push(line);
    else if (line.kind === 'item') current.rows.push(line.fields);
    else Object.assign(current.fields, line.fields);
  }
  return { rest, scores };
}
