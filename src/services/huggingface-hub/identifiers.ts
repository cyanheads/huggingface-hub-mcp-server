/**
 * @fileoverview Pure parsers for the identifiers that end up in a Hub URL: repository IDs, revisions, paths, and arXiv IDs. Each returns a value or a message the handler puts in its own error; a URL is parsed as text and never fetched.
 * @module services/huggingface-hub/identifiers
 */

import { plainValue } from './plain-text.js';
import type { RepoRef, RepoType } from './types.js';

/** A parsed identifier, or why it was refused. */
export type Parsed = { ok: true; value: string } | { message: string; ok: false };

const MAX_REPO_ID_CHARS = 300;
const MAX_REVISION_CHARS = 255;
const MAX_PATH_CHARS = 1_024;
/** Longest piece of a caller's text an error message repeats. */
const MAX_QUOTED_CHARS = 120;

const REPO_ID_PART = /^\w(?:[\w.-]{0,94}\w)?$/;
/** The scheme may be missing, as in an address copied from a browser: no host here is a namespace on the Hub. */
const HUB_URL = /^(?:https?:\/\/)?(?:www\.)?(?:huggingface|hf)\.co(?:\/|$)/i;
const HF_URI = /^hf:\/\//i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** Where a paper has a page: arxiv.org, and the Hub under the same ID. The scheme may be missing here too. */
const PAPER_URL =
  /^(?:https?:\/\/)?(?:(?:[\w-]+\.)?arxiv\.org\/(?:abs|pdf|html)|(?:(?:www\.)?huggingface\.co|hf\.co)\/papers)\//i;

const TYPE_BY_PREFIX: ReadonlyMap<string, RepoType> = new Map([
  ['models', 'model'],
  ['datasets', 'dataset'],
  ['spaces', 'space'],
]);

/** First parts no account can have, because the Hub's own addresses start with them. A model's file address starts with its ID, so `api/x` would be read from the API and `datasets/x` from a dataset. */
const HUB_ROUTES: ReadonlySet<string> = new Set(['api', ...TYPE_BY_PREFIX.keys()]);
/** The one fixed route under `/api/spaces/` that has the form of a Space ID. The others are single words. */
const SPACE_QUOTA_ROUTE = 'zero-gpu/quota';

/** First path segments of the pages a repository serves, which end a one-part ID in a URL. */
const REPO_PAGES: ReadonlySet<string> = new Set([
  'blame',
  'blob',
  'commit',
  'commits',
  'discussions',
  'raw',
  'resolve',
  'tree',
]);

const refuse = (message: string): Parsed => ({ ok: false, message });

const quote = (text: string): string =>
  `"${text.length > MAX_QUOTED_CHARS ? `${text.slice(0, MAX_QUOTED_CHARS)}…` : text}"`;

/** Whether `id` is `name` or `namespace/name` under the rules the Hub's own Python client enforces. */
function isRepoId(id: string): boolean {
  const parts = id.split('/');
  return parts.length <= 2 && parts.every(isNamespace) && !id.endsWith('.git');
}

/** Whether `text` can name a user or an organization: it has the form of an ID's first part. */
export const isNamespace = (text: string): boolean =>
  REPO_ID_PART.test(text) && !text.includes('--') && !text.includes('..');

/** Extracts a namespace before its length check. An empty address stays invalid, distinct from an omitted author. */
export function profileName(input: string): string {
  // A trailing slash may sit outside the quotes. Move it inside so two slashes still fail.
  const text = plainValue(input.replace(/(\p{Quotation_Mark})\/$/u, '/$1'));
  const address = HUB_URL.exec(text);
  const name = address ? text.slice(address[0].length).replace(/[?#].*$/s, '') : text;
  const author = name.replace(/\/$/, '');
  return address && HUB_ROUTES.has(author.toLowerCase()) ? '' : author;
}

/**
 * Reads a repository ID written as `name` (models and datasets only), `namespace/name`, either form under a `models/`, `datasets/`, or `spaces/` prefix, or a huggingface.co or hf.co address with or without `https://`, or an `hf://` one. Any of them can be in quotes and have typographic dashes, which no ID holds. A refusal repeats the input as it was written.
 */
export function parseRepoId(repoType: RepoType, input: string): Parsed {
  const written = input.trim();
  if (written.length > MAX_REPO_ID_CHARS) {
    return refuse(`A repository ID has at most ${MAX_REPO_ID_CHARS} characters.`);
  }

  const text = plainValue(written);
  const address = HUB_URL.exec(text) ?? HF_URI.exec(text);
  if (!address && ANY_SCHEME.test(text)) {
    return refuse(`${quote(written)} is not an address on huggingface.co.`);
  }
  const location = address
    ? text
        .slice(address[0].length)
        .replace(/[?#].*$/s, '')
        .replace(/\/$/, '')
    : text;
  const parts = location.split('/');

  const prefixType = parts.length > 1 ? TYPE_BY_PREFIX.get(parts[0] ?? '') : undefined;
  if (prefixType) parts.shift();
  // `namespace/name/` is clear, but in a bare `namespace/` the name is missing.
  if (parts.length > 2 && parts.at(-1) === '') parts.pop();
  // An address without a prefix is a model's; a bare ID says nothing about its type.
  const statedType = prefixType ?? (address ? 'model' : undefined);

  const idLength = parts.length > 2 && REPO_PAGES.has(parts[1] ?? '') ? 1 : 2;
  const id = parts.slice(0, idLength).join('/');
  if (!isRepoId(id)) {
    return refuse(`${quote(written)} is not a Hub repository ID in the form namespace/name.`);
  }
  const first = parts[0] ?? '';
  const isSpaceRoute = (statedType ?? repoType) === 'space' && id === SPACE_QUOTA_ROUTE;
  if (HUB_ROUTES.has(first) || isSpaceRoute) {
    const route = isSpaceRoute ? id : first;
    return refuse(
      `${quote(written)} names no repository: ${route} is an address of the Hub itself.`,
    );
  }
  if (statedType && statedType !== repoType) {
    return refuse(`${quote(written)} names a ${statedType}, not a ${repoType}.`);
  }
  // Models and datasets have legacy one-part IDs. Under `/api/spaces/` one word is never a Space, and some are routes with a quota of their own.
  if (repoType === 'space' && !id.includes('/')) {
    return refuse(`${quote(written)} names no repository: a Space ID is always namespace/name.`);
  }
  if (parts.length > idLength) {
    return refuse(
      `${quote(written)} continues past the repository ${id}. Pass ${id} alone, and give a revision or path in its own input.`,
    );
  }
  return { ok: true, value: id };
}

/** Checks a branch, tag, commit hash, or full ref name against git's ref-name rules. */
export function parseRevision(input: string): Parsed {
  const revision = input.trim();
  if (revision.length > MAX_REVISION_CHARS) {
    return refuse(`A revision has at most ${MAX_REVISION_CHARS} characters.`);
  }
  const isRef =
    revision !== '' &&
    revision.isWellFormed() &&
    !/[\s\p{Cc}~^:?*[\\]/u.test(revision) &&
    !/\.\.|\/\/|@\{/.test(revision) &&
    !/^\/|\/$|\.$|\.lock$/.test(revision) &&
    !/(?:^|\/)\./.test(revision);
  return isRef
    ? { ok: true, value: revision }
    : refuse(`${quote(revision)} cannot be a branch, tag, or commit.`);
}

/** Checks a path inside a repository, dropping one leading and one trailing slash. */
export function parsePath(input: string): Parsed {
  if (input.length > MAX_PATH_CHARS) {
    return refuse(`A path has at most ${MAX_PATH_CHARS} characters.`);
  }
  const path = input.replace(/^\//, '').replace(/\/$/, '');
  if (path.trim() === '') return refuse('The path is blank.');
  if (!path.isWellFormed() || /\p{Cc}/u.test(path)) {
    return refuse('The path holds a control character or a broken surrogate pair.');
  }
  if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return refuse(`${quote(path)} has an empty, "." or ".." segment.`);
  }
  return { ok: true, value: path };
}

/** Reads a post-2007 arXiv ID, without its `arXiv:` prefix, the address of its page on arxiv.org or the Hub, or its version suffix. */
export function parseArxivId(input: string): Parsed {
  const id = input
    .trim()
    .replace(PAPER_URL, '')
    .replace(/[?#].*$/s, '')
    .replace(/^arxiv:\s*/i, '')
    .replace(/\.pdf$/i, '')
    .replace(/v\d+$/i, '');
  return /^\d{4}\.\d{4,5}$/.test(id)
    ? { ok: true, value: id }
    : refuse(`${quote(input)} is not an arXiv ID in the form 2401.12345.`);
}

/**
 * The ID a repository has now, read from the address a request ended on. The Hub redirects an old or re-cased ID to the current one.
 *
 * @param route - The path segment that follows the ID, such as `tree`; undefined when the ID ends the path.
 * @returns The ID as sent when the address is not one of this repository's own.
 */
export function currentRepoId(finalUrl: URL, repo: RepoRef, route: string | undefined): string {
  const parts = finalUrl.pathname.split('/').slice(1);
  if (parts[0] === 'api') parts.splice(0, 2);
  else if (repo.type !== 'model') parts.shift();

  let idLength = parts.length;
  if (route !== undefined) {
    // A revision can have the route's own name, so the ID as sent is looked for first.
    if (parts.join('/').startsWith(`${repo.id}/${route}/`)) return repo.id;
    idLength = parts[2] === route ? 2 : 1;
    if (parts[idLength] !== route) return repo.id;
  }
  const id = parts.slice(0, idLength).join('/');
  return isRepoId(id) ? id : repo.id;
}
