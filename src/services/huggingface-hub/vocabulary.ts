/**
 * @fileoverview The tag values the Hub publishes, one list per kind, loaded on first use and refreshed daily, and the matching of a caller's filter value against them. No list is complete, so a value that is missing from one is disclosed, never refused.
 * @module services/huggingface-hub/vocabulary
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  internalError,
  McpError,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { type Copy, DailyCopy } from './cache.js';
import { type HubHttp, type HubScope, readJson } from './http.js';
import { dropUndefined } from './normalize.js';
import { plainQuotes, plainValue, unquoteValue, withoutAccents } from './plain-text.js';
import { type HubTag, TagSchema } from './schemas.js';
import type {
  ResolvedFilter,
  Vocabulary,
  VocabularyEntry,
  VocabularyKind,
  VocabularyRepoType,
} from './types.js';

/** Wait after a failed refresh, while the old copy is served. */
const FAILED_REFRESH_WAIT_MS = 10 * 60 * 1_000;
const MAX_SUGGESTIONS = 3;
/** Small dataset vocabularies whose full value list fits inline in an empty-search notice. */
const INLINE_LIST_KINDS: ReadonlySet<VocabularyKind> = new Set(['modality', 'format']);
const MAX_INLINE_VALUES = 25;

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
  readonly #lists = new Map<string, DailyCopy<LoadedList>>();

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
    const { fetchedAt, isStale, value } = await this.#list(repoType, kind, signal);
    return {
      entries: value.entries,
      fetchedAt: new Date(fetchedAt).toISOString(),
      stale: isStale,
    };
  }

  /** Matches the written value before its plain form. An unavailable list leaves the value unchecked. An empty result fails as `invalid_filter` in either case. */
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
    const unquoted = plainValue(written);
    const rest = withoutPrefix(unquoted, prefix).trim();
    const plain = input !== written || rest !== unquoted ? unquoteValue(rest) : plainValue(rest);
    const unmatched = { input, kind, repoType, value: plain, otherCodes: [], suggestions: [] };

    let list: LoadedList | undefined;
    try {
      list = (await this.#list(repoType, kind, signal)).value;
    } catch (error) {
      if (signal.aborted || !(error instanceof McpError)) throw error;
    }
    const match =
      list &&
      (findMatch(list, kind, written) ??
        findMatch(list, kind, plain) ??
        (kind === 'language' ? findBareLanguage(list, plain) : undefined));
    if ((match?.value ?? plain) === '') {
      throw validationError(`${kind} has no value after its prefix.`, {
        reason: 'invalid_filter',
        recovery: {
          hint: `Pass a value for ${kind} or omit it. Check hfhub_lookup_vocabulary (repo_type: ${repoType}, kind: ${kind}) for values.`,
        },
      });
    }
    if (!list) return { ...unmatched, status: 'unchecked' };
    if (match) return { ...unmatched, ...match, status: 'listed' };
    if (INLINE_LIST_KINDS.has(kind)) {
      const allValues = [...new Set(list.entries.map((entry) => entry.value))];
      if (allValues.length > 0 && allValues.length <= MAX_INLINE_VALUES) {
        return { ...unmatched, status: 'unlisted', allValues };
      }
    }
    return { ...unmatched, status: 'unlisted', suggestions: suggest(list, kind, plain) };
  }

  clear(): void {
    this.#lists.clear();
  }

  async #list(
    repoType: VocabularyRepoType,
    kind: VocabularyKind,
    signal: AbortSignal,
  ): Promise<Copy<LoadedList>> {
    const key = `${repoType}/${kind}`;
    const list = this.#lists.get(key) ?? this.#dailyList(repoType, kind);
    this.#lists.set(key, list);
    try {
      return await list.get(signal);
    } catch (error) {
      if (signal.aborted || !(error instanceof McpError)) throw error;
      if (error.data?.reason === 'rate_limited') throw error;
      throw serviceUnavailable(
        `Hugging Face's ${kind} list for ${repoType}s could not be loaded.`,
        { reason: 'vocabulary_unavailable' },
        { cause: error },
      );
    }
  }

  #dailyList(repoType: VocabularyRepoType, kind: VocabularyKind): DailyCopy<LoadedList> {
    const name = listName(repoType, kind);
    const operation = `${repoType} ${kind} list`;
    const load = async (scope: HubScope): Promise<LoadedList> => {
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
        scope,
      );
      return toList(tags, isTagInput(repoType, kind) ? '' : `${name}:`);
    };
    return new DailyCopy({ load, operation, retryWaitMs: FAILED_REFRESH_WAIT_MS });
  }
}

function listName(repoType: VocabularyRepoType, kind: VocabularyKind): string {
  const name = LIST_NAMES[repoType][kind];
  if (name === undefined) throw internalError(`Hugging Face has no ${kind} list for ${repoType}s.`);
  return name;
}
