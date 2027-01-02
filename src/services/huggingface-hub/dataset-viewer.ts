/**
 * @fileoverview What the Hub's dataset viewer knows of a dataset: the rows of its configurations and splits, the columns of one configuration, and why it has no answer. Holds the response schemas, the domain types, and what turns one into the other.
 * @module services/huggingface-hub/dataset-viewer
 */

import { z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { type ClassLabels, describeColumn } from './feature-type.js';
import type { HubAnswer } from './http.js';
import { dropUndefined } from './normalize.js';
import { maybe } from './schemas.js';

/** `estimated_num_rows` is null where the viewer has no estimate. */
const RowsShape = { num_rows: z.number(), estimated_num_rows: maybe(z.number()) };

/** Configurations without a result, each as a job of the viewer. */
const JobsSchema = z.array(z.object({ config: z.string() }));

/** `partial`, `pending`, and `failed` are required, so that a changed answer fails as unreadable instead of passing for a complete count. */
export const DatasetSizeSchema = z.object({
  size: z.object({
    dataset: z.object(RowsShape),
    configs: z.array(
      z.object({ ...RowsShape, config: z.string(), num_columns: maybe(z.number()) }),
    ),
    splits: z.array(z.object({ ...RowsShape, config: z.string(), split: z.string() })),
  }),
  partial: z.boolean(),
  pending: JobsSchema,
  failed: JobsSchema,
});
export type HubDatasetSize = z.infer<typeof DatasetSizeSchema>;

export const ConfigurationInfoSchema = z.object({
  dataset_info: z.object({
    features: z.record(z.string(), z.unknown()),
    splits: maybe(z.record(z.string(), z.object({ num_examples: maybe(z.number()) }))),
  }),
  partial: z.boolean(),
});
export type HubConfigurationInfo = z.infer<typeof ConfigurationInfoSchema>;

const ViewerFeatureSchema = z.object({
  feature_idx: maybe(z.number()),
  name: z.string(),
  type: z.unknown(),
});

const ViewerRowSchema = z.object({
  row_idx: z.number(),
  row: z.record(z.string(), z.unknown()),
  truncated_cells: maybe(z.array(z.string())),
});

/** Response shape shared by the dataset viewer's `/rows`, `/search`, and `/filter` endpoints. */
export const DatasetRowsSchema = z.object({
  features: z.array(ViewerFeatureSchema),
  rows: z.array(ViewerRowSchema),
  num_rows_total: z.number(),
  num_rows_per_page: maybe(z.number()),
  partial: z.boolean(),
});
export type HubDatasetRows = z.infer<typeof DatasetRowsSchema>;

/** A row count, with the viewer's estimate of the whole when it counted a part. */
interface RowCount {
  /** An extrapolation, which can come out below `row_count`. */
  estimated_row_count?: number;
  row_count?: number;
}

export interface Split extends RowCount {
  name: string;
}

export interface Configuration extends RowCount {
  column_count?: number;
  name: string;
  splits: Split[];
}

/** Fields of both answers. */
interface ViewerSource {
  /** Whether the viewer read only a part of the data, commonly the first 5 GB. */
  partial: boolean;
  /** The commit it read. */
  revision?: string;
}

/** The rows of a dataset. */
export interface DatasetSize extends ViewerSource, RowCount {
  /** Those the viewer has counted. */
  configurations: Configuration[];
  /** Names of those it could not process. */
  failed: string[];
  /** Names of those it has yet to process. */
  pending: string[];
}

/** One configuration in full. */
export interface ConfigurationDetails extends ViewerSource, Configuration {
  class_labels: ClassLabels[];
  columns: { name: string; type: string }[];
}

/** One column reported in the `features` array of a viewer row page. */
export interface DatasetFeature {
  name: string;
  /** Raw `datasets` feature descriptor, used for media-type detection. */
  type: unknown;
}

/** One unprojected, untruncated row as returned by `/rows`, `/search`, or `/filter`. */
export interface DatasetRowEntry {
  row: Record<string, unknown>;
  row_idx: number;
  /** Column names truncated upstream by the dataset viewer. */
  truncated_cells: string[];
}

/** One raw page of dataset rows from the viewer, kept unprojected in the cache. */
export interface DatasetRowsPage extends ViewerSource {
  features: DatasetFeature[];
  rows: DatasetRowEntry[];
  total_count: number;
}

/**
 * Why the viewer gives nothing on a dataset or a configuration.
 *
 * - `invalid_parameter`: a query parameter (such as `where` on `/filter`) was rejected with 422 `InvalidParameter`.
 * - `no_access`: the dataset is gated, or not public, which it does not tell apart.
 * - `not_ready`: it has yet to process the data, or its search/filter index is still loading.
 * - `renamed`: the ID is a former one.
 * - `unknown`: it holds nothing under that name.
 * - `unsupported`: it cannot process the data, or leaves the dataset out.
 */
export interface ViewerRefusal {
  /** The viewer's own name for the reason. */
  code: string;
  why: 'invalid_parameter' | 'no_access' | 'not_ready' | 'renamed' | 'unknown' | 'unsupported';
}

/** The codes that say something else than `unsupported`, which has several dozen. */
const REFUSALS: ReadonlyMap<string, ViewerRefusal['why']> = new Map([
  ['ExternalUnauthenticatedError', 'no_access'],
  ['ExternalAuthenticatedError', 'no_access'],
  ['InvalidParameter', 'invalid_parameter'],
  ['PreviousStepStillProcessingError', 'not_ready'],
  ['ResponseNotReady', 'not_ready'],
  ['RenamedDatasetError', 'renamed'],
  ['NotSupportedRenamedRepositoryError', 'renamed'],
  ['ConfigNotFoundError', 'unknown'],
  ['ResponseNotFound', 'unknown'],
]);

/** Reads the refusal out of a failed request. Undefined when the failure says nothing about the dataset. */
export function toRefusal(error: unknown): ViewerRefusal | undefined {
  if (!(error instanceof McpError) || error.data?.reason !== 'viewer_refused') return;
  const code = String(error.data.viewerCode);
  return { code, why: REFUSALS.get(code) ?? 'unsupported' };
}

const revisionOf = ({ headers }: HubAnswer): string | undefined =>
  headers.get('x-revision') ?? undefined;

const toRows = (rows: { estimated_num_rows?: number | undefined; num_rows: number }) => ({
  row_count: rows.num_rows,
  estimated_row_count: rows.estimated_num_rows,
});

export function toDatasetSize(
  { failed, partial, pending, size }: HubDatasetSize,
  answer: HubAnswer,
): DatasetSize {
  const splits = Map.groupBy(size.splits, ({ config }) => config);
  return dropUndefined({
    revision: revisionOf(answer),
    partial,
    // With nothing counted, the viewer's sum is a 0 that says nothing about the rows.
    ...(size.configs.length > 0 && toRows(size.dataset)),
    configurations: size.configs.map(({ config, num_columns, ...rows }) =>
      dropUndefined({
        name: config,
        ...toRows(rows),
        column_count: num_columns,
        splits: (splits.get(config) ?? []).map(({ split, ...counts }) =>
          dropUndefined({ name: split, ...toRows(counts) }),
        ),
      }),
    ),
    failed: failed.map(({ config }) => config),
    pending: pending.map(({ config }) => config),
  });
}

/** @param name - The configuration that was asked for. */
export function toConfigurationDetails(
  name: string,
  { dataset_info: { features, splits = {} }, partial }: HubConfigurationInfo,
  answer: HubAnswer,
): ConfigurationDetails {
  const counts = Object.entries(splits).map(([split, { num_examples }]) =>
    dropUndefined({ name: split, row_count: num_examples }),
  );
  const isCounted = counts.length > 0 && counts.every(({ row_count }) => row_count !== undefined);
  const columns = Object.entries(features).map(([column, feature]) => ({
    name: column,
    ...describeColumn(column, feature),
  }));
  return dropUndefined({
    name,
    revision: revisionOf(answer),
    partial,
    row_count: isCounted
      ? counts.reduce((sum, { row_count = 0 }) => sum + row_count, 0)
      : undefined,
    column_count: columns.length,
    splits: counts,
    columns: columns.map(({ name: column, type }) => ({ name: column, type })),
    class_labels: columns.flatMap(({ labels }) => labels),
  });
}

export function toDatasetRowsPage(
  { features, num_rows_total, partial, rows }: HubDatasetRows,
  answer: HubAnswer,
): DatasetRowsPage {
  return dropUndefined({
    revision: revisionOf(answer),
    partial,
    total_count: num_rows_total,
    features: features.map(({ name, type }) => ({ name, type })),
    rows: rows.map(({ row, row_idx, truncated_cells }) => ({
      row_idx,
      row,
      truncated_cells: truncated_cells ?? [],
    })),
  });
}
