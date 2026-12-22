/**
 * @fileoverview The tag values the Hub publishes, one list per kind, loaded on first use and refreshed daily, and the matching of a caller's filter value against them. No list is complete, so a value that is missing from one is disclosed, never refused.
 * @module services/huggingface-hub/vocabulary
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  internalError,
  McpError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { joinLoad } from './cache.js';
import { type HubHttp, readJson } from './http.js';
import { dropUndefined } from './normalize.js';
import { type HubTag, TagSchema } from './schemas.js';
import type {
  ResolvedFilter,
  Vocabulary,
  VocabularyEntry,
  VocabularyKind,
  VocabularyRepoType,
} from './types.js';

const LIST_TTL_MS = 24 * 60 * 60 * 1_000;
/** Wait after a failed refresh, while the old copy is served. */
const FAILED_REFRESH_WAIT_MS = 10 * 60 * 1_000;
const LOAD_TIMEOUT_MS = 15_000;
const MAX_SUGGESTIONS = 3;

/** The Hub's name for each list, which is also the prefix of its tags where they have one. A kind missing here is published for datasets alone. */
const LIST_NAMES: Readonly<
  Record<VocabularyRepoType, Readonly<Partial<Record<VocabularyKind, string>>>>
> = {
  model: {
    task: 'pipeline_tag',
    library: 'library',
    license: 'license',
    language: 'language',
    other: 'other',
  },
  dataset: {
    task: 'task_categories',
    subtask: 'task_ids',
    library: 'library',
    license: 'license',
    language: 'language',
    modality: 'modality',
    format: 'format',
    size_category: 'size_categories',
    other: 'other',
  },
};

/** Whether a kind's values go into the `tags` search input, which takes whole tags. */
const isTagInput = (repoType: VocabularyRepoType, kind: VocabularyKind): boolean =>
  kind === 'subtask' || kind === 'other' || (kind === 'library' && repoType === 'dataset');

/** One published list, and what its values are matched by. */
interface LoadedList {
  byFoldedLabel: ReadonlyMap<string, readonly VocabularyEntry[]>;
  byFoldedValue: ReadonlyMap<string, readonly VocabularyEntry[]>;
  byLabel: ReadonlyMap<string, readonly VocabularyEntry[]>;
  byValue: ReadonlyMap<string, readonly VocabularyEntry[]>;
  entries: readonly VocabularyEntry[];
  /** Epoch milliseconds. */
  fetchedAt: number;
}

interface ListState {
  readonly kind: VocabularyKind;
  list?: LoadedList;
  loading?: Promise<LoadedList> | undefined;
  /** The Hub's name for the list. */
  readonly name: string;
  /** Epoch milliseconds. Before this, the list at hand is served as it is. */
  nextLoadAt: number;
  readonly repoType: VocabularyRepoType;
}

/** Letter case and the choice of space, underscore, or hyphen carry no meaning in a value. */
const fold = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-');

const withoutPrefix = (text: string, prefix: string): string =>
  text.toLowerCase().startsWith(prefix) ? text.slice(prefix.length) : text;

function toList(tags: readonly HubTag[], prefix: string): LoadedList {
  const entries = tags
    .map(
      ({ id, label, subType }): VocabularyEntry =>
        dropUndefined({ value: withoutPrefix(id, prefix), label, tag: id, group: subType }),
    )
    // The Hub lists a mistyped `license: apache-2.0`. Inputs are trimmed, so no filter could send it.
    .filter(({ value }) => value === value.trim());
  return {
    entries,
    fetchedAt: Date.now(),
    byValue: Map.groupBy(entries, ({ value }) => value),
    byLabel: Map.groupBy(entries, ({ label }) => label),
    byFoldedValue: Map.groupBy(entries, ({ value }) => fold(value)),
    byFoldedLabel: Map.groupBy(entries, ({ label }) => fold(label)),
  };
}

type Match = Pick<ResolvedFilter, 'otherCodes' | 'value'>;

/** The first entry in Hub order. */
function firstOf(entries: readonly VocabularyEntry[] | undefined): Match | undefined {
  const entry = entries?.[0];
  return entry && { value: entry.value, otherCodes: [] };
}

/** The entry that carries a label. Several language codes can share one, and the two-letter code is the one in wide use. */
function labelled(
  entries: readonly VocabularyEntry[] | undefined,
  kind: VocabularyKind,
): Match | undefined {
  if (kind !== 'language') return firstOf(entries);
  const codes = entries?.map(({ value }) => value) ?? [];
  const value = codes.find((code) => code.length === 2) ?? codes[0];
  return value === undefined
    ? undefined
    : { value, otherCodes: codes.filter((code) => code !== value) };
}

/** An exact label goes before a folded value: `Lao` is the label of `lo`, and folds to the rarer code `lao`. */
const findMatch = (list: LoadedList, kind: VocabularyKind, value: string): Match | undefined =>
  firstOf(list.byValue.get(value)) ??
  labelled(list.byLabel.get(value), kind) ??
  firstOf(list.byFoldedValue.get(fold(value))) ??
  labelled(list.byFoldedLabel.get(fold(value)), kind);

/** Whether `text` holds each word after the one before it. */
function holdsInOrder(text: string, words: readonly string[]): boolean {
  let from = 0;
  return words.every((word) => {
    const at = text.indexOf(word, from);
    from = at + word.length;
    return at >= 0;
  });
}

/** Listed values that hold the words of `value` in the same order, in themselves or in their label: `speech to text` is not `text-to-speech`. */
function suggest(list: LoadedList, value: string): string[] {
  const words = fold(value).split('-').filter(Boolean);
  if (words.length === 0) return [];
  return list.entries
    .filter(({ label, value: listed }) =>
      [listed, label].some((text) => holdsInOrder(fold(text), words)),
    )
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.value);
}

export class VocabularyStore {
  readonly #http: HubHttp;
  readonly #states = new Map<string, ListState>();

  constructor(http: HubHttp) {
    this.#http = http;
  }

  /**
   * One list, from memory while it is under a day old.
   *
   * @throws {McpError} `rate_limited`, or `vocabulary_unavailable` when the list never loaded and cannot be read now.
   */
  async get(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    signal: AbortSignal,
  ): Promise<Vocabulary> {
    const { entries, fetchedAt } = await this.#list(repoType, kind, signal);
    return {
      entries,
      fetchedAt: new Date(fetchedAt).toISOString(),
      stale: Date.now() - fetchedAt >= LIST_TTL_MS,
    };
  }

  /** Matches a filter value against its list. When the list cannot be read, the value is `unchecked`. */
  async resolve(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    text: string,
    signal: AbortSignal,
  ): Promise<ResolvedFilter> {
    const input = text.trim();
    const prefix = isTagInput(repoType, kind) ? '' : `${listName(repoType, kind)}:`;
    const value = withoutPrefix(input, prefix).trim();
    const written = { input, kind, repoType, value, otherCodes: [], suggestions: [] };

    let list: LoadedList;
    try {
      list = await this.#list(repoType, kind, signal);
    } catch (error) {
      if (signal.aborted || !(error instanceof McpError)) throw error;
      return { ...written, status: 'unchecked' };
    }
    const match = findMatch(list, kind, value);
    return match
      ? { ...written, ...match, status: 'listed' }
      : { ...written, status: 'unlisted', suggestions: suggest(list, value) };
  }

  clear(): void {
    this.#states.clear();
  }

  async #list(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    signal: AbortSignal,
  ): Promise<LoadedList> {
    const key = `${repoType}/${kind}`;
    const state = this.#states.get(key) ?? {
      kind,
      name: listName(repoType, kind),
      nextLoadAt: 0,
      repoType,
    };
    this.#states.set(key, state);
    if (state.list && Date.now() < state.nextLoadAt) return state.list;
    try {
      return await joinLoad(() => {
        state.loading ??= this.#refresh(state);
        return state.loading;
      }, signal);
    } catch (error) {
      if (signal.aborted || !(error instanceof McpError)) throw error;
      if (state.list) return state.list;
      if (error.data?.reason === 'rate_limited') throw error;
      throw serviceUnavailable(
        `Hugging Face's ${kind} list for ${repoType}s could not be loaded.`,
        { reason: 'vocabulary_unavailable' },
        { cause: error },
      );
    }
  }

  async #refresh(state: ListState): Promise<LoadedList> {
    try {
      const list = await this.#load(state);
      state.list = list;
      state.nextLoadAt = list.fetchedAt + LIST_TTL_MS;
      return list;
    } catch (error) {
      state.nextLoadAt = Date.now() + FAILED_REFRESH_WAIT_MS;
      throw error;
    } finally {
      state.loading = undefined;
    }
  }

  /** Runs on its own clock and log context, since it belongs to every caller that waits for it. */
  async #load({ kind, name, repoType }: ListState): Promise<LoadedList> {
    const operation = `${repoType} ${kind} list`;
    const clock = new AbortController();
    const timer = setTimeout(() => clock.abort(), LOAD_TIMEOUT_MS);
    try {
      const tags = await this.#http.request(
        {
          operation,
          quota: 'api',
          segments: ['api', `${repoType}s-tags-by-type`],
          query: [['type', name]],
        },
        {
          read: (answer) =>
            Object.values(
              readJson(answer, z.object({ [name]: z.array(TagSchema) }), operation),
            ).flat(),
        },
        { ...requestContextService.createRequestContext({ operation }), signal: clock.signal },
      );
      return toList(tags, isTagInput(repoType, kind) ? '' : `${name}:`);
    } catch (error) {
      if (!clock.signal.aborted) throw error;
      throw timeout(`Hugging Face did not return the ${operation} in time.`, undefined, {
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

function listName(repoType: VocabularyRepoType, kind: VocabularyKind): string {
  const name = LIST_NAMES[repoType][kind];
  if (name === undefined) throw internalError(`Hugging Face has no ${kind} list for ${repoType}s.`);
  return name;
}
