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

/** The most models, and the most datasets, that the Hub gives as links of one Space and searches by. It takes the first ones on the card, repeats included, and says nothing of the rest. */
export const HUB_LINK_CAP = 200;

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
  /** Provider names as the Hub writes them, joined by commas, or `all`. A model matches when any of them serves it now. */
  inferenceProvider?: string | undefined;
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
  /** Inference providers serving the model now. Absent when the Hub does not say. */
  live_providers?: string[];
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

/** What is known of the links the Hub may have left out of a Space's `models` and `datasets`. */
export interface LinkLimits {
  /** Different IDs on the card, when there are more than the Hub gives. */
  datasets_declared_count?: number;
  /** Set on a list as long as the Hub ever gives. */
  datasets_may_be_cut?: true;
  models_declared_count?: number;
  models_may_be_cut?: true;
}

export interface SpaceRow extends RowBase, LinkLimits {
  datasets: string[];
  models: string[];
  runtime_stage?: string;
  sdk?: string;
  short_description?: string;
  title?: string;
}

/** A hosted API that serves a model, as the Hub lists it. */
export interface InferenceProvider {
  adapter?: string;
  provider: string;
  /** The provider's own name for the model, or for the endpoint that loads an adapter. */
  provider_model_id?: string;
  status?: string;
  task?: string;
}

/** A storage volume mounted into a Space at runtime, as the Hub lists it. */
export interface SpaceVolume {
  mount_path: string;
  read_only?: boolean;
  revision?: string;
  source: string;
  type: string;
}

/** One repository's record. Fields that do not apply to its type are absent. */
export interface RepoRecord extends RepoAddress, LinkLimits {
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
  /** Read from one GGUF file, which need not be the model itself. */
  gguf?: { architecture?: string; context_length?: number; file_parameter_count?: number };
  hardware?: string;
  hub_url: string;
  /** Hosted APIs the Hub lists for a model, whatever their status. Absent when it does not say. */
  inference_providers?: InferenceProvider[];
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
  /** ID of the model the author names as newer, as declared. */
  newer_version?: string;
  parameter_count?: number;
  parameters_by_dtype?: { count: number; dtype: string }[];
  pretty_name?: string;
  /** Copies of a Space set to run at once, or `auto` where no number is fixed. */
  replicas_requested?: number | 'auto';
  repo_type: RepoType;
  /** Revision reported by the Space runtime, even when stopped. */
  runtime_commit?: string;
  /** Error message reported by the Space runtime, stripped of VT/ANSI escapes with LF line endings. */
  runtime_error?: string;
  runtime_stage?: string;
  safetensors_bytes?: number;
  sdk?: string;
  sdk_version?: string;
  short_description?: string;
  size_category?: string;
  /** Null when the Space never sleeps by itself, absent when the Hub does not say. */
  sleep_after_seconds?: number | null;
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
  /** Storage volumes mounted into the Space at runtime. */
  volumes?: SpaceVolume[];
}

/** What the Hub's malware and pickle scanners reported. */
export interface SecurityScan {
  flagged_files: { level: string; path: string }[];
  scan_complete: boolean;
}

/** What a file turned out to be. */
export type FileContent =
  | { kind: 'text'; text: string }
  | { kind: 'binary' }
  /** The file exceeds the 16 MiB read limit, learned from its LFS pointer or Hub header without downloading it. */
  | { kind: 'too_large'; sha256?: string; sizeBytes: number };

/** One file of a repository at a revision. */
export interface RepoFile {
  address: RepoAddress;
  /** The commit the file was read from. */
  commit: string;
  content: FileContent;
  /** Bytes of the file before line endings were normalized (the declared size when `content` is `too_large`). */
  sizeBytes: number;
}

/** One file or folder in a listing. */
export interface TreeEntry {
  /** ID of the entry's git object: a file's blob, which for one stored in LFS is the pointer, or a folder's tree. */
  git_oid?: string;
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

/** Public repository counts reported on a Hub account overview, omitted per type when absent or unreadable. */
export type AccountCounts = Partial<Record<RepoType, number>>;

/**
 * What the Hub has under the name of an account or a repository. `sent` is the name a search used.
 *
 * - `exact`: that very name.
 * - `other`: another one, because `sent` differs in case or is a former ID.
 * - `missing`: nothing public.
 * - `disabled`: a repository it gives no access to, whatever its name is now.
 * - `unchecked`: not known, because the Hub could not be asked.
 */
export type NameCheck =
  | { counts?: AccountCounts; sent: string; status: 'exact' }
  | { counts?: AccountCounts; current: string; sent: string; status: 'other' }
  | { sent: string; status: 'disabled' | 'missing' | 'unchecked' };

/** How a filter value the caller wrote was matched against its vocabulary. */
export interface ResolvedFilter {
  /** For an unlisted value of a small vocabulary (`modality` or `format`), every loaded Hub value in Hub order. Present only when the loaded list is non-empty and within the inline cap. */
  allValues?: string[];
  /** Set when the input is a listed language code and not a name. `nameless` is one of two or three letters that the Hub lists with the code itself as its label. */
  givenCode?: 'named' | 'nameless';
  /** The value as the caller wrote it, trimmed. */
  input: string;
  kind: VocabularyKind;
  /** Other codes that carry the same language label, whether the input was that label or a code. */
  otherCodes: string[];
  repoType: VocabularyRepoType;
  /** `unchecked` when the vocabulary could not be loaded. */
  status: 'listed' | 'unchecked' | 'unlisted';
  /** For an unlisted value, up to three listed ones: the language a regional code starts with, then those that hold all of its words. */
  suggestions: string[];
  /** The value to send. Unless listed, it is the input with plain dashes and without its prefix and quotes. */
  value: string;
}
