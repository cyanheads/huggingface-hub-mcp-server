/**
 * @fileoverview Inputs and output fields that several tools share. Form clients send every unset field as `''`, so each optional input here reads a blank as unset.
 * @module mcp-server/tools/schema-helpers
 */

import { z } from '@cyanheads/mcp-ts-core';
import { profileName } from '@/services/huggingface-hub/identifiers.js';
import {
  plainDashes,
  plainLatinWords,
  plainQuotes,
  plainValue,
  plainWords,
  withoutAccents,
} from '@/services/huggingface-hub/plain-text.js';
import { REPO_TYPES } from '@/services/huggingface-hub/types.js';

/** Trims a string and turns a blank one into `undefined`. */
export function blankToUndefined(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() || undefined : value;
}

/** Reads a one-line input: trims it, turns a blank into `undefined`, and turns each run of whitespace into one space, since Markdown shows a line break in a code span as a space. */
function toOneLine(value: unknown): unknown {
  const text = blankToUndefined(value);
  return typeof text === 'string' ? text.replace(/\s+/g, ' ') : text;
}

const foldName = (name: string): string => name.toLowerCase().replace(/[\s_-]+/g, '');

/**
 * Preprocess for an enum input: a blank reads as unset, and case, spaces, hyphens, and underscores are ignored. Text that names no option passes through, so the enum rejects it and lists the options.
 *
 * @param aliases - Other spellings with one certain meaning.
 */
export function foldEnum<const T extends readonly string[]>(
  options: T,
  aliases: Readonly<Record<string, T[number]>> = {},
): (value: unknown) => unknown {
  const byName = new Map<string, string>([
    ...Object.entries(aliases).map(([alias, option]) => [foldName(alias), option] as const),
    ...options.map((option) => [foldName(option), option] as const),
  ]);
  return (value) => {
    const text = blankToUndefined(value);
    return typeof text === 'string' ? (byName.get(foldName(text)) ?? text) : text;
  };
}

/**
 * Preprocess for a list input: a lone string or number becomes a one-element list, each element is read as one line, blank elements are dropped, and an empty list reads as unset. A string that starts with `[` is left for the framework, which parses a stringified list.
 */
export function toList(value: unknown): unknown {
  const given = blankToUndefined(value);
  const isLone = typeof given === 'number' || (typeof given === 'string' && !given.startsWith('['));
  const list = isLone ? [given] : given;
  if (!Array.isArray(list)) return list;
  const kept = list.map(toOneLine).filter((item) => item !== undefined);
  return kept.length > 0 ? kept : undefined;
}

/** Most characters a text input takes, by what it holds. Each is well above the longest real value, which docs/design.md gives. */
export const MAX_CHARS = {
  /** Words to look for in names. */
  words: 200,
  /** The Hub's own limit for a user or organization. */
  namespace: 96,
  /** A value or label from a tag list, with or without its prefix. */
  filterValue: 200,
  /** A repository or arXiv ID, or the web address of one. */
  id: 300,
  /** A whole tag. The longest hold a repository ID. */
  tag: 300,
  /** A `next_cursor` around the longest Hub token it can hold. */
  cursor: 6_000,
} as const;

/**
 * An optional one-line text input. The limit counts what is left after trimming and after `toPlain`.
 *
 * @param toPlain - Rewrites the line, for an input where a pasted dash or quote is never meant as one.
 */
export const optionalText = (
  maxChars: number,
  toPlain: (text: string) => string = (text) => text,
) =>
  z.preprocess((value) => {
    const text = toOneLine(value);
    return typeof text === 'string' ? toPlain(text) : text;
  }, z.string().max(maxChars).optional());

/**
 * Wraps a number input so that a blank reads as unset. Digits sent as text are read here too, because the framework repairs those only on a field without a preprocess.
 */
export const optionalNumber = <T extends z.ZodType>(number: T) =>
  z.preprocess((value) => {
    const given = blankToUndefined(value);
    return typeof given === 'string' && /^\d+$/.test(given) ? Number(given) : given;
  }, number);

/** Wraps a boolean input as {@link optionalNumber} does a number. */
export const optionalFlag = <T extends z.ZodType>(flag: T) =>
  z.preprocess((value) => {
    const given = blankToUndefined(value);
    const word = typeof given === 'string' ? given.toLowerCase() : given;
    return word === 'true' || word === 'false' ? word === 'true' : given;
  }, flag);

/** An integer of at least `minimum` that advertises no maximum; `.int()` alone advertises 9007199254740991. */
export const wholeNumber = (minimum: number) =>
  z.number().int().min(minimum).meta({ maximum: undefined });

const PLURAL_REPO_TYPES = { models: 'model', datasets: 'dataset', spaces: 'space' } as const;

/** Preprocess for a `repo_type` enum of any subset of the types. The plurals read as the singular. */
export const foldRepoType = foldEnum(REPO_TYPES, PLURAL_REPO_TYPES);

/** `repo_type`. Required, because one ID can exist under several types. */
export const repoTypeInput = z
  .preprocess(foldRepoType, z.enum(REPO_TYPES))
  .describe('Kind of repository: model, dataset, or space.');

/** `repo_id`. The handler reads it with `parseRepoId`, which also checks its length. */
export const repoIdInput = z
  .string()
  .describe(
    'Repository ID as namespace/name, exactly as a search returns it. Its huggingface.co address works too.',
  );

/** `revision`. The handler checks it with `parseRevision`. */
export const revisionInput = z
  .preprocess(blankToUndefined, z.string().default('main'))
  .describe(
    'Branch, tag, commit hash, or ref such as refs/convert/parquet. A commit hash keeps later calls on the same version.',
  );

/** `path` of a folder: a blank or `/` is the root, which reads as unset. The handler checks the rest, untrimmed, with `parsePath`. */
export const folderPathInput = z
  .preprocess((value) => {
    const path = blankToUndefined(value);
    return path === undefined || path === '/' ? undefined : value;
  }, z.string().optional())
  .describe('Folder to list, relative to the repository root. Omit for the root.');

/** `sections` of a README. Digits sent as text are read as numbers here, which the framework does not do behind a preprocess. */
export const sectionsInput = z
  .preprocess((value) => {
    const list = toList(value);
    return Array.isArray(list)
      ? list.map((item) => (typeof item === 'string' && /^\d+$/.test(item) ? Number(item) : item))
      : list;
  }, z.array(wholeNumber(0)).optional())
  .describe(
    'Section numbers from the outline. Each selected section comes back once, in document order. Section 0 is the metadata block. Omit for the whole card, or for its outline when the card is long.',
  );

/** `cursor` of any list. */
export const cursorInput = optionalText(MAX_CHARS.cursor).describe(
  'next_cursor from the page before. Send it with the same arguments; only limit may change.',
);

/** `name_contains` of a list this server filters itself, with {@link filterByWords}. */
export const nameContainsInput = optionalText(MAX_CHARS.words, (text) =>
  plainQuotes(plainValue(text)),
).describe(
  'Words to look for. Every word must appear; case, accents, and the style of dashes and quotes are ignored.',
);

/** `text` as {@link filterByWords} compares it. */
const foldText = (text: string): string =>
  plainQuotes(plainDashes(withoutAccents(text))).toLowerCase();

/** Test before reading a list. Punctuation, including a quote, can itself match a name. */
export const hasNameFragment = (text: string): boolean => foldText(text).trim().length > 0;

const withoutQuotes = (text: string): string => text.replaceAll("'", '');

/**
 * The rows that hold every word of `filter`, each word in at least one of the row's texts, ignoring case, accents, and the style of dashes and quotes. A quote can be a part of a name or stand around a word, so when no row matches with quotes, they are left out on both sides.
 */
export function filterByWords<Row>(
  rows: readonly Row[],
  filter: string,
  textsOf: (row: Row) => readonly string[],
): Row[] {
  const candidates = rows.map((row) => ({ row, texts: textsOf(row).map(foldText) }));
  const matching = (read: (text: string) => string): Row[] => {
    const words = read(foldText(filter)).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    return candidates
      .filter(({ texts }) => words.every((word) => texts.some((text) => read(text).includes(word))))
      .map(({ row }) => row);
  };
  const withQuotes = matching((text) => text);
  return withQuotes.length > 0 ? withQuotes : matching(withoutQuotes);
}

/** Search inputs with one meaning on every search tool. */
export const queryInput = optionalText(MAX_CHARS.words, plainWords).describe(
  'Words to match in repository IDs; an ID must hold all of them. A whole ID works too. Quotes are ignored.',
);
/** Dataset and Space queries. The model endpoint already matches accented queries. */
export const latinQueryInput = optionalText(MAX_CHARS.words, plainLatinWords).describe(
  'Words to match in repository IDs. An ID must hold all of them. A whole ID works too. Quotes and Latin accents are ignored.',
);
export const authorInput = optionalText(MAX_CHARS.namespace, profileName).describe(
  'One user or organization. Pass the namespace before the slash in an ID or its huggingface.co or hf.co profile address. Case must match.',
);
export const arxivIdInput = optionalText(MAX_CHARS.id).describe(
  'arXiv ID of a paper the repository is tagged with, such as 2401.12345. An arXiv: prefix, an arxiv.org or huggingface.co/papers address, and a version suffix are accepted.',
);
export const gatedInput = optionalFlag(z.boolean().optional()).describe(
  'true for repositories whose files need approval, granted automatically or by the authors; false for open ones. Omit for both.',
);
export const licenseInput = optionalText(MAX_CHARS.filterValue).describe(
  'One declared license, such as apache-2.0 or license:apache-2.0. Filters combine with AND, so compare licenses with one search each.',
);
export const languageInput = optionalText(MAX_CHARS.filterValue).describe(
  'One language code or English name, such as ja, language:ja or Japanese.',
);
/** Extra tags. Each search describes it with its own examples. */
export const tagsInput = z.preprocess(
  toList,
  z.array(z.string().max(MAX_CHARS.tag)).max(10).optional(),
);

/** Output fields that name the repository a tool read. */
export const repoOutput = {
  repo_type: z.enum(REPO_TYPES).describe('Kind of repository.'),
  repo_id: z.string().describe('Current repository ID.'),
  requested_id: z
    .string()
    .optional()
    .describe('The ID that was asked for, when the Hub now uses another.'),
} satisfies Record<string, z.ZodType>;

/** Output fields of a search row and of a repository record, for every type. */
export const activityOutput = {
  licenses: z
    .array(z.string())
    .describe('Licenses the author declared. Empty when none is declared; can hold several.'),
  likes: z.number().optional().describe('Likes on the Hub.'),
  trending_score: z.number().optional().describe('The score the Hub sorts trending by.'),
  created_at: z
    .string()
    .optional()
    .describe(
      'Creation time (ISO 8601). The Hub kept none before 2022-03-02, so older repositories show that day.',
    ),
  last_modified: z.string().optional().describe('Time of the last change (ISO 8601).'),
} satisfies Record<string, z.ZodType>;

/** Output fields that models and datasets have and Spaces do not. */
export const downloadOutput = {
  gated: z
    .string()
    .optional()
    .describe('no, auto (approved on request), or manual (reviewed by the authors).'),
  downloads_30d: z.number().optional().describe('Downloads in the last 30 days.'),
  downloads_all_time: z.number().optional().describe('All-time downloads.'),
} satisfies Record<string, z.ZodType>;

/** `next_cursor` on lists of files, refs and vocabulary entries. */
export const nextCursorOutput = z
  .string()
  .optional()
  .describe(
    'Present only while more rows remain. For the next page, call again with the same arguments and this value as cursor.',
  );

/** The Hub can supply a continuation at an exact page boundary. */
export const searchCursorOutput = nextCursorOutput.describe(
  'For the next page, call again with the same arguments and this value as cursor. A full search page can have a cursor even when the next page is empty.',
);
