/**
 * @fileoverview Turns parsed Hub responses into domain rows and records. A list the Hub omits is empty, which is how it reports none; any other field it omits stays absent, and so do the inference providers, of which it reports none as an empty list.
 * @module services/huggingface-hub/normalize
 */

import { isRecord } from '@cyanheads/mcp-ts-core/utils';
import { parseRepoId } from './identifiers.js';
import type {
  HubDataset,
  HubDatasetRecord,
  HubInferenceProviders,
  HubModel,
  HubModelRecord,
  HubRefs,
  HubSecurityScan,
  HubSpace,
  HubSpaceRecord,
  HubSpaceVolume,
  HubTreeEntry,
} from './schemas.js';
import {
  type DatasetRow,
  HUB_LINK_CAP,
  type ModelRow,
  type RefRow,
  type RepoAddress,
  type RepoRecord,
  type RepoType,
  type SecurityScan,
  type SpaceRow,
  type SpaceVolume,
  type TreeEntry,
} from './types.js';

type OptionalKeys<T> = { [K in keyof T]: undefined extends T[K] ? K : never }[keyof T];

/** `T` with every key that may hold `undefined` made optional instead. */
type Defined<T> = Omit<T, OptionalKeys<T>> & {
  [K in OptionalKeys<T>]?: Exclude<T[K], undefined>;
};

/** Drops the keys that hold `undefined`, so an absent field is absent from the result. */
export function dropUndefined<T extends object>(value: T): Defined<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as Defined<T>;
}

/** Reads a card value that authors write as one string or a list. Elements that are not strings are dropped. */
export function toStringList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

const tagValues = (tags: readonly string[] | undefined, prefix: string): string[] =>
  (tags ?? []).filter((tag) => tag.startsWith(prefix)).map((tag) => tag.slice(prefix.length));

const toGated = (gated: string | false | undefined): string | undefined =>
  gated === false ? 'no' : gated;

/** Whether the `gated` of a row or a record says that the repository needs approval. */
export const isGated = (gated: string | undefined): boolean =>
  gated !== undefined && gated !== 'no';

/** The Hub's excerpt of a card is flattened Markdown, full of tab and newline runs. Of the entities the author wrote, the Hub leaves only `&nbsp;` undecoded; any other one was written as text. */
const collapseWhitespace = (text: string | undefined): string | undefined =>
  text?.replaceAll('&nbsp;', ' ').replace(/\s+/g, ' ').trim() || undefined;

const toCard = (cardData: unknown): Record<string, unknown> => (isRecord(cardData) ? cardData : {});

/** A card value when it is text; YAML can hold any type under any key. */
function cardText(card: Record<string, unknown>, key: string): string | undefined {
  const value = Object.hasOwn(card, key) ? card[key] : undefined;
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

const cardList = (card: Record<string, unknown>, key: string): string[] =>
  toStringList(Object.hasOwn(card, key) ? card[key] : undefined);

const toCounts = (counts: Record<string, number> | undefined): [string, number][] | undefined =>
  counts && Object.entries(counts);

const rowBase = (repo: HubModel | HubDataset | HubSpace) => ({
  likes: repo.likes,
  trending_score: repo.trendingScore,
  created_at: repo.createdAt,
  last_modified: repo.lastModified,
});

const downloads = (repo: HubModel | HubDataset) => ({
  gated: toGated(repo.gated),
  downloads_30d: repo.downloads,
  downloads_all_time: repo.downloadsAllTime,
});

const lineage = (model: HubModel) => ({
  base_model_relation: model.baseModels?.relation,
  base_models: model.baseModels?.models?.map(({ id }) => id),
});

/** The providers that serve a model now, which are the ones the Hub's filter counts. Undefined when the Hub leaves out a status, since a list without that provider would look complete. */
const toLiveProviders = (providers: HubInferenceProviders): string[] | undefined =>
  providers?.every(({ status }) => status !== undefined)
    ? providers.filter(({ status }) => status === 'live').map(({ provider }) => provider)
    : undefined;

export function toModelRow(model: HubModel): ModelRow {
  return dropUndefined({
    repo_id: model.id,
    task: model.pipeline_tag,
    library: model.library_name,
    licenses: tagValues(model.tags, 'license:'),
    parameter_count: model.safetensors?.total,
    ...lineage(model),
    live_providers: toLiveProviders(model.inferenceProviderMapping),
    ...downloads(model),
    ...rowBase(model),
  });
}

const datasetTags = (dataset: HubDataset) => ({
  tasks: tagValues(dataset.tags, 'task_categories:'),
  modalities: tagValues(dataset.tags, 'modality:'),
  formats: tagValues(dataset.tags, 'format:'),
  size_category: tagValues(dataset.tags, 'size_categories:')[0],
});

export function toDatasetRow(dataset: HubDataset): DatasetRow {
  return dropUndefined({
    repo_id: dataset.id,
    description: collapseWhitespace(dataset.description),
    licenses: tagValues(dataset.tags, 'license:'),
    languages: tagValues(dataset.tags, 'language:'),
    main_branch_bytes: dataset.mainSize,
    ...datasetTags(dataset),
    ...downloads(dataset),
    ...rowBase(dataset),
  });
}

/** What the Hub may have left out of a list of links. It cuts one at {@link HUB_LINK_CAP} without a word, so any list of that length may be cut, and a card that declares more IDs shows that it was. */
function linkLimits(
  listed: readonly string[] | undefined,
  declared: readonly string[],
): { declaredCount?: number; mayBeCut?: true } {
  if (listed?.length !== HUB_LINK_CAP) return {};
  const { size } = new Set(declared);
  return { mayBeCut: true, ...(size > HUB_LINK_CAP && { declaredCount: size }) };
}

/** Spaces carry no `license:` tag, so the card is the only source. */
const spaceFields = (space: HubSpace, card: Record<string, unknown>) => {
  const models = linkLimits(space.models, cardList(card, 'models'));
  const datasets = linkLimits(space.datasets, cardList(card, 'datasets'));
  return {
    title: cardText(card, 'title'),
    short_description: cardText(card, 'short_description'),
    sdk: space.sdk,
    runtime_stage: space.runtime?.stage,
    licenses: cardList(card, 'license'),
    models: space.models ?? [],
    models_may_be_cut: models.mayBeCut,
    models_declared_count: models.declaredCount,
    datasets: space.datasets ?? [],
    datasets_may_be_cut: datasets.mayBeCut,
    datasets_declared_count: datasets.declaredCount,
  };
};

export function toSpaceRow(space: HubSpace): SpaceRow {
  return dropUndefined({
    repo_id: space.id,
    ...spaceFields(space, toCard(space.cardData)),
    ...rowBase(space),
  });
}

const SHARED_CARD_KEYS = ['license', 'license_name', 'license_link', 'tags'];

/** Card keys whose values a record shows, as a field or among its tags. */
const SHOWN_CARD_KEYS: Readonly<Record<RepoType, ReadonlySet<string>>> = {
  model: new Set([
    ...SHARED_CARD_KEYS,
    'base_model',
    'base_model_relation',
    'datasets',
    'language',
    'library_name',
    'new_version',
    'pipeline_tag',
  ]),
  dataset: new Set([
    ...SHARED_CARD_KEYS,
    'annotations_creators',
    'language',
    'language_creators',
    'multilinguality',
    'pretty_name',
    'size_categories',
    'source_datasets',
    'task_categories',
    'task_ids',
  ]),
  space: new Set([
    ...SHARED_CARD_KEYS,
    'app_file',
    'datasets',
    'models',
    'sdk',
    'sdk_version',
    'short_description',
    'title',
  ]),
};

/** Shown keys that a record reads with {@link cardText}, so a value of another type is missing from it. */
const TEXT_CARD_KEYS: ReadonlySet<string> = new Set([
  'app_file',
  'license_link',
  'license_name',
  'pretty_name',
  'sdk_version',
  'short_description',
  'title',
]);

/** The start of an ID under an account. No account name holds a dot or is one letter long, so `example.com/x` and `N/A` are not IDs. */
const UNDER_ACCOUNT = /^[\w-]{2,}\//;

/**
 * The model an author names as newer, from the card's `new_version`. Authors type it by hand and the Hub does not check it, so a value that is no model ID, or is this model's own, names none. One word alone names none either: a legacy ID has that form, and so does "soon".
 */
function newerVersion(value: unknown, { repo_id, requested_id }: RepoAddress): string | undefined {
  if (typeof value !== 'string') return;
  const id = parseRepoId('model', value);
  if (!id.ok || !UNDER_ACCOUNT.test(id.value)) return;
  const isOwn = [repo_id, requested_id].some(
    (own) => own?.toLowerCase() === id.value.toLowerCase(),
  );
  return isOwn ? undefined : id.value;
}

/** The tag of a linked base model. The Hub repeats it with the relation in the middle, which this leaves out. */
const LINKED_BASE_MODEL = /^base_model:[^:]+$/;

/** What a record holds that a card key is checked against. */
interface ShownValues {
  address: RepoAddress;
  /** The IDs a Space's record gives under a card key. Other types have none, and show such a key among their tags. */
  links: ReadonlyMap<string, ReadonlySet<string>>;
  tags: ReadonlySet<string>;
}

/**
 * Whether a record shows what the card says under `key`. The Hub links only the base models it can find, so a card that names more than it links has some the record lacks. A former ID counts as linked: the Hub gives the current one in its place. Of a Space's models and datasets it gives the first ones, spelled as on the card.
 */
function isShown(
  type: RepoType,
  key: string,
  value: unknown,
  { address, links, tags }: ShownValues,
): boolean {
  if (!SHOWN_CARD_KEYS[type].has(key)) return false;
  if (value === null) return true;
  if (TEXT_CARD_KEYS.has(key)) return typeof value === 'string';
  if (key === 'new_version') return newerVersion(value, address) !== undefined;
  const items: unknown[] = [value].flat();
  if (key === 'base_model') {
    return items.length <= [...tags].filter((tag) => LINKED_BASE_MODEL.test(tag)).length;
  }
  const linked = links.get(key);
  return items.every((item) => {
    if (typeof item === 'string') return !linked || linked.has(item) || item.trim() === '';
    // YAML reads an unquoted `no` as false, which no list of a record can hold. A number or a boolean can still be a tag. An object or a list cannot, and converting one to text can throw.
    return (typeof item === 'number' || typeof item === 'boolean') && tags.has(String(item));
  });
}

/** Where a record was read from: the address its request ended on. */
export interface RecordSource extends RepoAddress {
  hub_url: string;
}

const recordBase = <T extends RepoType>(
  type: T,
  repo: HubModelRecord | HubDatasetRecord | HubSpaceRecord,
  card: Record<string, unknown>,
  source: RecordSource,
  links: ShownValues['links'] = new Map(),
) => {
  const tags = repo.tags ?? [];
  const shown: ShownValues = { address: source, links, tags: new Set(tags) };
  return {
    ...source,
    repo_type: type,
    commit: repo.sha,
    disabled: repo.disabled,
    license_name: cardText(card, 'license_name'),
    license_link: cardText(card, 'license_link'),
    stored_bytes_all_revisions: repo.usedStorage,
    tags,
    arxiv_ids: tagValues(repo.tags, 'arxiv:'),
    dois: tagValues(repo.tags, 'doi:'),
    unlisted_card_keys: Object.entries(card)
      .filter(([key, value]) => !isShown(type, key, value, shown))
      .map(([key]) => key),
    ...rowBase(repo),
  };
};

/** The card's own list, since the Hub tags a model with bare codes that nothing marks as languages. Some authors also write a `language:` tag, and some repeat a language. */
const modelLanguages = (model: HubModelRecord, card: Record<string, unknown>): string[] => [
  ...new Set([...cardList(card, 'language'), ...tagValues(model.tags, 'language:')]),
];

/** The `language:` tags, into which the Hub turns the card's list, else that list. */
function datasetLanguages(dataset: HubDatasetRecord, card: Record<string, unknown>): string[] {
  const tagged = tagValues(dataset.tags, 'language:');
  return tagged.length > 0 ? tagged : cardList(card, 'language');
}

export function toModelRecord(model: HubModelRecord, source: RecordSource): RepoRecord {
  const card = toCard(model.cardData);
  /** The Hub reads one GGUF file of a repository that can hold many, and it can pick an adapter or an image projector. Its count is never the model's `parameter_count`. */
  const gguf = dropUndefined({
    architecture: model.gguf?.architecture,
    context_length: model.gguf?.context_length,
    file_parameter_count: model.gguf?.total,
  });
  return dropUndefined({
    ...recordBase('model', model, card, source),
    ...downloads(model),
    ...lineage(model),
    newer_version: newerVersion(card.new_version, source),
    licenses: tagValues(model.tags, 'license:'),
    languages: modelLanguages(model, card),
    task: model.pipeline_tag,
    library: model.library_name,
    parameter_count: model.safetensors?.total,
    parameters_by_dtype: toCounts(model.safetensors?.parameters)?.map(([dtype, count]) => ({
      dtype,
      count,
    })),
    safetensors_bytes: model.safetensors?.totalFileSize,
    gguf: Object.keys(gguf).length > 0 ? gguf : undefined,
    training_datasets: tagValues(model.tags, 'dataset:'),
    derived_model_counts: toCounts(model.childrenModelCount)?.map(([relation, count]) => ({
      relation,
      count,
    })),
    inference_providers: model.inferenceProviderMapping?.map((entry) =>
      dropUndefined({
        provider: entry.provider,
        provider_model_id: entry.providerId,
        task: entry.task,
        status: entry.status,
        adapter: entry.adapter,
      }),
    ),
  });
}

export function toDatasetRecord(dataset: HubDatasetRecord, source: RecordSource): RepoRecord {
  const card = toCard(dataset.cardData);
  return dropUndefined({
    ...recordBase('dataset', dataset, card, source),
    ...downloads(dataset),
    ...datasetTags(dataset),
    licenses: tagValues(dataset.tags, 'license:'),
    languages: datasetLanguages(dataset, card),
    pretty_name: cardText(card, 'pretty_name'),
    description: collapseWhitespace(dataset.description),
    subtasks: tagValues(dataset.tags, 'task_ids:'),
    main_branch_bytes: dataset.mainSize,
  });
}

/**
 * Strips ECMA-48 / VT escape sequences (CSI, OSC, DCS/SOS/PM/APC, and nF/2-byte ESC) in a single
 * linear pass, consistently across Bun and Node.
 */
function stripVtSequences(text: string): string {
  const len = text.length;
  let chunks: string[] | undefined;
  let chunkStart = 0;
  let i = 0;

  const flushBefore = (pos: number): void => {
    chunks ??= [];
    if (pos > chunkStart) chunks.push(text.slice(chunkStart, pos));
  };

  const skipCsi = (): void => {
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c >= 0x30 && c <= 0x3f) i += 1;
      else break;
    }
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c >= 0x20 && c <= 0x2f) i += 1;
      else break;
    }
    if (i < len) {
      const c = text.charCodeAt(i);
      if (c >= 0x40 && c <= 0x7e) i += 1;
    }
  };

  const skipString = (allowBel: boolean): void => {
    while (i < len) {
      const c = text.charCodeAt(i);
      if ((allowBel && c === 0x07) || c === 0x9c || c === 0x18 || c === 0x1a) {
        i += 1;
        return;
      }
      if (c === 0x1b) {
        if (text.charCodeAt(i + 1) === 0x5c) i += 2;
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const c = text.charCodeAt(i);
    if (c === 0x1b) {
      flushBefore(i);
      const next = text.charCodeAt(i + 1);
      if (next === 0x5b) {
        i += 2;
        skipCsi();
      } else if (next === 0x5d) {
        i += 2;
        skipString(true);
      } else if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        i += 2;
        skipString(false);
      } else if (next >= 0x20 && next <= 0x2f) {
        i += 1;
        while (i < len && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i += 1;
        if (i < len && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x7e) i += 1;
      } else if (next >= 0x30 && next <= 0x7e) {
        i += 2;
      } else {
        i += 1;
      }
      chunkStart = i;
    } else if (c === 0x9b) {
      flushBefore(i);
      i += 1;
      skipCsi();
      chunkStart = i;
    } else if (c === 0x9d) {
      flushBefore(i);
      i += 1;
      skipString(true);
      chunkStart = i;
    } else if (c === 0x90 || c === 0x98 || c === 0x9e || c === 0x9f) {
      flushBefore(i);
      i += 1;
      skipString(false);
      chunkStart = i;
    } else if (c === 0x9c) {
      flushBefore(i);
      i += 1;
      chunkStart = i;
    } else {
      i += 1;
    }
  }

  if (!chunks) return text;
  if (chunkStart < len) chunks.push(text.slice(chunkStart));
  return chunks.join('');
}

function sanitizeRuntimeError(message: string | undefined): string | undefined {
  if (message === undefined) return undefined;
  const cleaned = stripVtSequences(message).replace(/\r\n?/g, '\n');
  return cleaned.trim() === '' ? undefined : cleaned;
}

function toSpaceVolumes(volumes: readonly HubSpaceVolume[] | undefined): SpaceVolume[] | undefined {
  if (!volumes || volumes.length === 0) return undefined;
  return volumes.map((volume) =>
    dropUndefined({
      type: volume.type,
      source: volume.source,
      mount_path: volume.mountPath,
      read_only: volume.readOnly,
      revision: volume.revision,
    }),
  );
}

export function toSpaceRecord(space: HubSpaceRecord, source: RecordSource): RepoRecord {
  const card = toCard(space.cardData);
  const domain = space.runtime?.domains?.[0]?.domain;
  const fields = spaceFields(space, card);
  const links = new Map([
    ['models', new Set(fields.models)],
    ['datasets', new Set(fields.datasets)],
  ]);
  return dropUndefined({
    ...recordBase('space', space, card, source, links),
    ...fields,
    sdk_version: cardText(card, 'sdk_version'),
    app_file: cardText(card, 'app_file'),
    runtime_commit: space.runtime?.sha,
    runtime_error: sanitizeRuntimeError(space.runtime?.errorMessage),
    volumes: toSpaceVolumes(space.runtime?.volumes),
    hardware: space.runtime?.hardware?.requested,
    // The Hub gives a static Space a replica count and, now and then, a sleep time, though nothing of it runs.
    ...(space.sdk !== 'static' && {
      sleep_after_seconds: space.runtime?.gcTimeout,
      replicas_requested: space.runtime?.replicas?.requested,
    }),
    app_url: domain === undefined ? undefined : `https://${domain}`,
  });
}

export function toSecurityScan(scan: HubSecurityScan): SecurityScan {
  return { scan_complete: scan.scansDone, flagged_files: scan.filesWithIssues };
}

/** On a gated repository the Hub masks each LFS hash with asterisks, which is no hash to compare a file against. */
const SHA256 = /^[0-9a-f]{64}$/;

export function toTreeEntry(entry: HubTreeEntry): TreeEntry {
  const { lastCommit, lfs } = entry;
  return dropUndefined({
    path: entry.path,
    type: entry.type,
    size_bytes: entry.type === 'directory' ? undefined : entry.size,
    sha256: SHA256.test(lfs?.oid ?? '') ? lfs?.oid : undefined,
    git_oid: entry.oid,
    last_commit: lastCommit && {
      commit: lastCommit.id,
      title: lastCommit.title,
      date: lastCommit.date,
    },
  });
}

/** Branches, then tags, then conversions. Only a conversion needs its full ref name as a revision. */
export function toRefRows(refs: HubRefs): RefRow[] {
  const rows = (kind: RefRow['kind'], list: HubRefs['branches']): RefRow[] =>
    (list ?? []).map(({ name, ref, targetCommit }) => ({
      kind,
      name,
      revision: kind === 'convert' ? ref : name,
      commit: targetCommit,
    }));
  return [
    ...rows('branch', refs.branches),
    ...rows('tag', refs.tags),
    ...rows('convert', refs.converts),
  ];
}
