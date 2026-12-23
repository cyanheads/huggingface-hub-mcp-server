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
import { plainQuotes, plainValue, withoutAccents } from './plain-text.js';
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
  byBareLabel: ReadonlyMap<string, readonly VocabularyEntry[]>;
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
export const fold = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-');

/** `text` folded without its accents and with one kind of apostrophe. Not for a first match, since an accent alone tells some languages apart: Barí is not Bari. */
const foldBare = (text: string): string => fold(plainQuotes(withoutAccents(text)));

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
    byBareLabel: Map.groupBy(entries, ({ label }) => foldBare(label)),
  };
}

type Match = Pick<ResolvedFilter, 'givenCode' | 'otherCodes' | 'value'>;

/** The first entry in Hub order. */
function firstOf(entries: readonly VocabularyEntry[] | undefined): Match | undefined {
  const entry = entries?.[0];
  return entry && { value: entry.value, otherCodes: [] };
}

/** The entry found by its value. A language code comes with the other codes of its label, since authors tag one language under any of them. */
function valued(
  list: LoadedList,
  kind: VocabularyKind,
  entries: readonly VocabularyEntry[] | undefined,
): Match | undefined {
  const entry = entries?.[0];
  if (kind !== 'language' || !entry) return firstOf(entries);
  const { label, value } = entry;
  return {
    value,
    // The list also has a few whole words, such as `code` and `multilingual`, which are their own names.
    givenCode: label === value && value.length <= 3 ? 'nameless' : 'named',
    otherCodes: (list.byLabel.get(label) ?? [])
      .map((same) => same.value)
      .filter((code) => code !== value),
  };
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

/** `text` folded without the word "license", which adds nothing in a list of licenses: the Hub's label for `mit` is `mit`, while a license file says MIT License. */
const foldLicense = (text: string): string =>
  fold(text)
    .split('-')
    .filter((word) => word !== 'license')
    .join('-');

/** An exact label goes before a folded value: `Lao` is the label of `lo`, and folds to the rarer code `lao`. */
const findMatch = (list: LoadedList, kind: VocabularyKind, value: string): Match | undefined =>
  valued(list, kind, list.byValue.get(value)) ??
  labelled(list.byLabel.get(value), kind) ??
  valued(list, kind, list.byFoldedValue.get(fold(value))) ??
  labelled(list.byFoldedLabel.get(fold(value)), kind) ??
  (kind === 'license' ? firstOf(list.byFoldedValue.get(foldLicense(value))) : undefined);

/** The language whose name is `value` but for accents and apostrophes. None when that is true of two names, which can be two languages. */
function findBareLanguage(list: LoadedList, value: string): Match | undefined {
  const entries = list.byBareLabel.get(foldBare(value)) ?? [];
  return new Set(entries.map(({ label }) => label)).size === 1
    ? labelled(entries, 'language')
    : undefined;
}

/** Whether `text` holds each word after the one before it. */
function holdsInOrder(text: string, words: readonly string[]): boolean {
  let from = 0;
  return words.every((word) => {
    const at = text.indexOf(word, from);
    from = at + word.length;
    return at >= 0;
  });
}

/** `text` as suggestions compare it: accents and quotes play no part, since a suggestion only has to be close. */
const foldLoosely = (text: string): string => foldBare(text).replaceAll("'", '');

/** Listed values that hold the words of `value` in the same order, in themselves or in their label: `speech to text` is not `text-to-speech`. */
function withWordsOf(list: LoadedList, value: string): string[] {
  const words = foldLoosely(value).split('-').filter(Boolean);
  if (words.length === 0) return [];
  return list.entries
    .filter(({ label, value: listed }) =>
      [listed, label].some((text) => holdsInOrder(foldLoosely(text), words)),
    )
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.value);
}

/** Values to offer for one that is not listed, the closest first. A regional or script form of a language, such as `zh-CN`, comes with the code it starts with: the Hub lists no such form. */
function suggest(list: LoadedList, kind: VocabularyKind, value: string): string[] {
  const start = kind === 'language' ? /^([^-_]+)[-_]/.exec(value)?.[1] : undefined;
  const closest = [
    ...(start === undefined ? [] : (list.byFoldedValue.get(fold(start)) ?? [])),
    ...(list.byBareLabel.get(foldBare(value)) ?? []),
  ].map((entry) => entry.value);
  return [...new Set([...closest, ...withWordsOf(list, value)])].slice(0, MAX_SUGGESTIONS);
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

  /** Matches a filter value against its list: as written, then in its plain form, then as a language name without its accents. When the list cannot be read, the value is `unchecked`. */
  async resolve(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    text: string,
    signal: AbortSignal,
  ): Promise<ResolvedFilter> {
    const input = text.trim();
    const prefix = isTagInput(repoType, kind) ? '' : `${listName(repoType, kind)}:`;
    const written = withoutPrefix(input, prefix).trim();
    // Quotes can stand around the prefix too, so it is looked for again inside them.
    const plain = plainValue(withoutPrefix(plainValue(written), prefix).trim());
    const unmatched = { input, kind, repoType, value: plain, otherCodes: [], suggestions: [] };

    let list: LoadedList;
    try {
      list = await this.#list(repoType, kind, signal);
    } catch (error) {
      if (signal.aborted || !(error instanceof McpError)) throw error;
      return { ...unmatched, status: 'unchecked' };
    }
    const match =
      findMatch(list, kind, written) ??
      findMatch(list, kind, plain) ??
      (kind === 'language' ? findBareLanguage(list, plain) : undefined);
    return match
      ? { ...unmatched, ...match, status: 'listed' }
      : { ...unmatched, status: 'unlisted', suggestions: suggest(list, kind, plain) };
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
