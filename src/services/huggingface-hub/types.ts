/**
 * @fileoverview Domain types for the Hugging Face Hub service. Rows and records use the tools' output field names, so a handler returns them as they are; a field the Hub omits is absent, never defaulted.
 * @module services/huggingface-hub/types
 */

/** Repository types, as the tools name them. */
export const REPO_TYPES = ['model', 'dataset', 'space'] as const;
export type RepoType = (typeof REPO_TYPES)[number];

/** A repository to read. `id` has passed `parseRepoId`. */
export interface RepoRef {
  id: string;
  type: RepoType;
}

/** The ID a repository is known by now, and the ID that was asked for when the two differ. */
export interface RepoAddress {
  repo_id: string;
  requested_id?: string;
}

/** How a model derives from its base model. */
export const BASE_MODEL_RELATIONS = [
  'adapter',
  'drafter',
  'finetune',
  'merge',
  'quantized',
] as const;
export type BaseModelRelation = (typeof BASE_MODEL_RELATIONS)[number];

/** SDKs a Space can be built on. */
export const SPACE_SDKS = ['gradio', 'docker', 'static', 'streamlit'] as const;
export type SpaceSdk = (typeof SPACE_SDKS)[number];

/** Row-count buckets of a dataset, smallest first. */
export const SIZE_CATEGORIES = [
  'n<1K',
  '1K<n<10K',
  '10K<n<100K',
  '100K<n<1M',
  '1M<n<10M',
  '10M<n<100M',
  '100M<n<1B',
  '1B<n<10B',
  '10B<n<100B',
  '100B<n<1T',
  'n>1T',
] as const;
export type SizeCategory = (typeof SIZE_CATEGORIES)[number];

/** Sort orders, always descending. */
export const MODEL_SORTS = ['downloads', 'likes', 'trending', 'created', 'modified'] as const;
export type ModelSort = (typeof MODEL_SORTS)[number];

export const DATASET_SORTS = [...MODEL_SORTS, 'size'] as const;
export type DatasetSort = (typeof DATASET_SORTS)[number];

/** No `downloads`: the Hub accepts it for Spaces and returns an order with no meaning. */
export const SPACE_SORTS = ['likes', 'trending', 'created', 'modified'] as const;
export type SpaceSort = (typeof SPACE_SORTS)[number];

/** Search inputs every repository type shares. */
interface SearchBase {
  author?: string | undefined;
  /** Continuation token the Hub issued for the page before. */
  hubCursor?: string | undefined;
  limit: number;
  /** Words to match in repository IDs. */
  query?: string | undefined;
  /** Extra tags, sent exactly as written. */
  tags?: readonly string[] | undefined;
}

export interface ModelSearch extends SearchBase {
  arxivId?: string | undefined;
  baseModel?: string | undefined;
  /** Narrows `baseModel`; ignored without it. */
  baseModelRelation?: BaseModelRelation | undefined;
  gated?: boolean | undefined;
  language?: string | undefined;
  library?: string | undefined;
  license?: string | undefined;
  maxParameters?: number | undefined;
  minParameters?: number | undefined;
  sort: ModelSort;
  task?: string | undefined;
  trainedOnDataset?: string | undefined;
}

export interface DatasetSearch extends SearchBase {
  arxivId?: string | undefined;
  format?: string | undefined;
  gated?: boolean | undefined;
  language?: string | undefined;
  license?: string | undefined;
  modality?: string | undefined;
  sizeCategory?: SizeCategory | undefined;
  sort: DatasetSort;
  task?: string | undefined;
}

export interface SpaceSearch extends SearchBase {
  sdk?: SpaceSdk | undefined;
  sort: SpaceSort;
  usesDataset?: string | undefined;
  usesModel?: string | undefined;
}

/** One page of search rows. `hubCursor` is present only while more rows remain. */
export interface SearchPage<Row> {
  hubCursor?: string;
  rows: Row[];
}

/** Fields every search row carries. Dates are ISO 8601. */
interface RowBase {
  created_at?: string;
  last_modified?: string;
  /** As declared by the author; empty when none is. */
  licenses: string[];
  likes?: number;
  repo_id: string;
  trending_score?: number;
}

export interface ModelRow extends RowBase {
  base_model_relation?: string;
  base_models?: string[];
  downloads_30d?: number;
  downloads_all_time?: number;
  /** `no`, `auto`, or `manual`. */
  gated?: string;
  library?: string;
  parameter_count?: number;
  task?: string;
}

export interface DatasetRow extends RowBase {
  description?: string;
  downloads_30d?: number;
  downloads_all_time?: number;
  formats: string[];
  /** `no`, `auto`, or `manual`. */
  gated?: string;
  languages: string[];
  main_branch_bytes?: number;
  modalities: string[];
  size_category?: string;
  tasks: string[];
}

export interface SpaceRow extends RowBase {
  datasets: string[];
  models: string[];
  runtime_stage?: string;
  sdk?: string;
  short_description?: string;
  title?: string;
}

/** One repository's record. Fields that do not apply to its type are absent. */
export interface RepoRecord extends RepoAddress {
  app_file?: string;
  app_url?: string;
  arxiv_ids: string[];
  base_model_relation?: string;
  base_models?: string[];
  commit?: string;
  created_at?: string;
  datasets?: string[];
  derived_model_counts?: { count: number; relation: string }[];
  description?: string;
  disabled?: boolean;
  dois: string[];
  downloads_30d?: number;
  downloads_all_time?: number;
  formats?: string[];
  gated?: string;
  gguf?: { architecture?: string; context_length?: number };
  hardware?: string;
  hub_url: string;
  languages?: string[];
  last_modified?: string;
  library?: string;
  license_link?: string;
  license_name?: string;
  licenses: string[];
  likes?: number;
  main_branch_bytes?: number;
  modalities?: string[];
  models?: string[];
  parameter_count?: number;
  parameters_by_dtype?: { count: number; dtype: string }[];
  pretty_name?: string;
  repo_type: RepoType;
  runtime_stage?: string;
  safetensors_bytes?: number;
  sdk?: string;
  sdk_version?: string;
  short_description?: string;
  size_category?: string;
  stored_bytes_all_revisions?: number;
  subtasks?: string[];
  tags: string[];
  task?: string;
  tasks?: string[];
  title?: string;
  training_datasets?: string[];
  trending_score?: number;
  /** Card metadata keys that no other field here carries. */
  unlisted_card_keys: string[];
}

/** What the Hub's malware and pickle scanners reported. */
export interface SecurityScan {
  flagged_files: { level: string; path: string }[];
  scan_complete: boolean;
}

/** What a file's bytes turned out to be. */
export type FileContent =
  | { kind: 'text'; text: string }
  /** The Hub sent a Git LFS pointer in place of the file; the figures are the real file's. */
  | { kind: 'lfs_pointer'; sha256: string; sizeBytes: number }
  | { kind: 'binary' };

/** One file of a repository at a revision. */
export interface RepoFile {
  address: RepoAddress;
  /** The commit the file was read from. */
  commit: string;
  content: FileContent;
  /** Bytes the Hub sent, before line endings were normalized. */
  sizeBytes: number;
}

/** One file or folder in a listing. */
export interface TreeEntry {
  last_commit?: { commit: string; date: string; title: string };
  path: string;
  /** SHA-256 of a file stored in LFS. */
  sha256?: string;
  /** Absent on directories, for which the Hub reports 0. */
  size_bytes?: number;
  type: string;
}

export interface TreeQuery {
  hubCursor?: string | undefined;
  includeLastCommit: boolean;
  limit: number;
  /** Folder to list; the root when absent. */
  path?: string | undefined;
  recursive: boolean;
  revision: string;
}

/** One page of a file listing. `hubCursor` is present only while more entries remain. */
export interface TreePage {
  address: RepoAddress;
  entries: TreeEntry[];
  hubCursor?: string;
}

export interface RefRow {
  commit: string;
  kind: 'branch' | 'convert' | 'tag';
  name: string;
  /** What the other tools accept as `revision`. */
  revision: string;
}

/** Every branch, then every tag, then every conversion, each in Hub order. */
export interface RefList {
  address: RepoAddress;
  refs: RefRow[];
}

/** Repository types with a published vocabulary. */
export const VOCABULARY_REPO_TYPES = ['model', 'dataset'] as const;
export type VocabularyRepoType = (typeof VOCABULARY_REPO_TYPES)[number];

/** Vocabularies the Hub publishes. Some exist for datasets alone. */
export const VOCABULARY_KINDS = [
  'task',
  'subtask',
  'library',
  'license',
  'language',
  'modality',
  'format',
  'size_category',
  'other',
] as const;
export type VocabularyKind = (typeof VOCABULARY_KINDS)[number];

export interface VocabularyEntry {
  /** Task family, on task lists. */
  group?: string;
  label: string;
  /** The value as a repository's tags show it. */
  tag: string;
  /** The value to pass to the vocabulary's search input. */
  value: string;
}

export interface Vocabulary {
  entries: readonly VocabularyEntry[];
  /** ISO 8601 time this copy was read from the Hub. */
  fetchedAt: string;
  /** True when the copy is past its lifetime and could not be refreshed. */
  stale: boolean;
}

/** How a filter value the caller wrote was matched against its vocabulary. */
export interface ResolvedFilter {
  /** The value as the caller wrote it, trimmed. */
  input: string;
  kind: VocabularyKind;
  /** Other codes that carry the same language label. */
  otherCodes: string[];
  repoType: VocabularyRepoType;
  /** `unchecked` when the vocabulary could not be loaded. */
  status: 'listed' | 'unchecked' | 'unlisted';
  /** For an unlisted value, up to three listed ones that hold all of its words. */
  suggestions: string[];
  /** The value to send. */
  value: string;
}
