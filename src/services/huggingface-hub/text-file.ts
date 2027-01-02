/**
 * @fileoverview Pure functions for a repository's text files: telling text from a Git LFS pointer or a binary, normalizing line endings, and cutting a character range.
 * @module services/huggingface-hub/text-file
 */

const LFS_POINTER =
  /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize (\d+)\n?$/;

/** What a `/raw/` file's bytes turned out to be: text, a Git LFS pointer, or binary. */
export type RawContent =
  | { kind: 'text'; text: string }
  /** The Hub sent a Git LFS pointer in place of the file; the figures are the real file's. */
  | { kind: 'lfs_pointer'; sha256: string; sizeBytes: number }
  | { kind: 'binary' };

/** What a resolved file's bytes turned out to be: text or binary, without re-checking for an LFS pointer. */
export type ResolvedContent = { kind: 'text'; text: string } | { kind: 'binary' };

/** One part of a text. Positions count UTF-16 code units. */
export interface TextPart {
  /** Position after the last character of the part. */
  end: number;
  /** Where the next part starts. Present only while characters remain. */
  nextOffset?: number;
  start: number;
  text: string;
}

/** Reads a resolved file's bytes as UTF-8 text with CRLF and CR turned into LF, or binary. Does not treat an LFS pointer as an indirection. */
export function readResolvedContent(bytes: Uint8Array): ResolvedContent {
  let decoded: string;
  try {
    // `ignoreBOM` keeps a leading byte-order mark in the text, which would otherwise be dropped.
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { kind: 'binary' };
  }
  if (decoded.includes('\0')) return { kind: 'binary' };
  return { kind: 'text', text: decoded.replace(/\r\n?/g, '\n') };
}

/** Reads a `/raw/` file's bytes as UTF-8 text with CRLF and CR turned into LF, or says why they are not text. */
export function readContent(bytes: Uint8Array): RawContent {
  const resolved = readResolvedContent(bytes);
  if (resolved.kind !== 'text') return resolved;
  const [, sha256, size] = LFS_POINTER.exec(resolved.text) ?? [];
  return sha256 && size ? { kind: 'lfs_pointer', sha256, sizeBytes: Number(size) } : resolved;
}

const splitsPair = (text: string, position: number): boolean =>
  /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(position - 1, position + 1));

/**
 * Cuts the part of `text` that starts at `offset` and holds about `maxChars` characters. A start inside a surrogate pair moves back one and an end inside one moves forward one. An offset at or past the end gives an empty part.
 */
export function sliceText(text: string, offset: number, maxChars: number): TextPart {
  if (offset >= text.length) return { start: offset, end: offset, text: '' };
  const start = splitsPair(text, offset) ? offset - 1 : offset;
  const wanted = Math.min(offset + maxChars, text.length);
  const end = splitsPair(text, wanted) ? wanted + 1 : wanted;
  return {
    start,
    end,
    text: text.slice(start, end),
    ...(end < text.length && { nextOffset: end }),
  };
}
