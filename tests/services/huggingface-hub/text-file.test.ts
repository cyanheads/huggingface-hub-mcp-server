/**
 * @fileoverview Tests for reading a file's bytes as text and for cutting character ranges: line endings, LFS pointers, binaries, surrogate pairs, and parts that join back into the file.
 * @module tests/services/huggingface-hub/text-file.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  readContent,
  readResolvedContent,
  sliceText,
} from '@/services/huggingface-hub/text-file.js';
import { readCard } from '../../fixtures/huggingface-hub/read-card.js';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** One character, two UTF-16 units, four UTF-8 bytes. */
const EMOJI = String.fromCharCode(0xd83d, 0xde00);
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const SHA256 = '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db';
const POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${SHA256}\nsize 90868376\n`;

describe('readContent', () => {
  describe('text', () => {
    it.each([
      ['plain text', 'MIT License\n', 'MIT License\n'],
      ['an empty file', '', ''],
      ['characters of every UTF-8 length', `a${String.fromCharCode(0xe9, 0x4e2d)}${EMOJI}`, null],
      ['CRLF', 'a\r\nb\r\n', 'a\nb\n'],
      ['CR', 'a\rb\r', 'a\nb\n'],
      ['mixed line endings', 'a\r\nb\rc\nd', 'a\nb\nc\nd'],
      ['CR before CRLF, which is two breaks', 'a\r\r\nb', 'a\n\nb'],
      ['LF before CR, which is two breaks', 'a\n\rb', 'a\n\nb'],
      ['a byte-order mark, which stays', `${BYTE_ORDER_MARK}{}`, null],
      ['control characters other than NUL', `a${String.fromCharCode(1, 0x1b, 0x7f)}\tb`, null],
      ['trailing spaces and blank lines', 'a  \n\n\n', null],
    ])('reads %s', (_case, file, expected) => {
      expect(readContent(utf8(file))).toEqual({ kind: 'text', text: expected ?? file });
    });

    it('reads a recorded README unchanged', () => {
      const card = readCard('long');
      expect(readContent(utf8(card))).toEqual({ kind: 'text', text: card });
    });
  });

  describe('LFS pointer', () => {
    it('is told from text, with the hash and size of the real file', () => {
      expect(readContent(utf8(POINTER))).toEqual({
        kind: 'lfs_pointer',
        sha256: SHA256,
        sizeBytes: 90_868_376,
      });
    });

    it('may lack the final line break', () => {
      expect(readContent(utf8(POINTER.trimEnd()))).toMatchObject({ kind: 'lfs_pointer' });
    });

    it('keeps the size of a file larger than 4 GiB', () => {
      const pointer = POINTER.replace('90868376', '6938078334');
      expect(readContent(utf8(pointer))).toMatchObject({ sizeBytes: 6_938_078_334 });
    });

    it('keeps a size of 0 bytes', () => {
      const pointer = POINTER.replace('90868376', '0');
      expect(readContent(utf8(pointer))).toEqual({
        kind: 'lfs_pointer',
        sha256: SHA256,
        sizeBytes: 0,
      });
    });

    it.each([
      ['text after it', `${POINTER}and more\n`],
      ['text before it', `A pointer looks like this:\n${POINTER}`],
      ['another version', POINTER.replace('spec/v1', 'spec/v2')],
      ['another host', POINTER.replace('git-lfs.github.com', 'git-lfs.example.com')],
      ['a short hash', POINTER.replace(SHA256, SHA256.slice(1))],
      ['another hash function', POINTER.replace('sha256', 'sha512')],
      ['no size line', POINTER.split('size')[0] ?? ''],
      ['a size that is not a number', POINTER.replace('90868376', 'big')],
      ['only its first line', 'version https://git-lfs.github.com/spec/v1\n'],
    ])('is not read from a file with %s', (_case, file) => {
      expect(readContent(utf8(file))).toEqual({ kind: 'text', text: file });
    });
  });

  describe('binary', () => {
    it.each([
      ['a PNG header', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
      ['NUL inside ASCII text', [0x61, 0x00, 0x62]],
      ['NUL alone', [0x00]],
      ['a byte UTF-8 never uses', [0x61, 0xff]],
      ['a stray continuation byte', [0x80]],
      ['a character cut short at the end', [0x61, 0xe4, 0xb8]],
      ['an overlong slash', [0xc0, 0xaf]],
      ['an encoded surrogate', [0xed, 0xa0, 0x80]],
      ['Latin-1 text', [0x63, 0x61, 0x66, 0xe9, 0x0a]],
      ['UTF-16 text', [0xff, 0xfe, 0x61, 0x00]],
    ])('is %s', (_case, bytes) => {
      expect(readContent(Uint8Array.from(bytes))).toEqual({ kind: 'binary' });
    });
  });

  it('never leaves a carriage return, and loses no other character', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constantFrom('\r\n', '\r', '\n'),
            fc.string({ unit: 'grapheme', maxLength: 5 }).filter((text) => !/[\r\n\0]/.test(text)),
          ),
        ),
        (pieces) => {
          const content = readContent(utf8(pieces.join('')));
          if (content.kind !== 'text') throw new Error(`Read as ${content.kind}.`);
          expect(content.text).not.toContain('\r');
          expect(content.text.replaceAll('\n', '')).toBe(
            pieces.filter((piece) => !/[\r\n]/.test(piece)).join(''),
          );
        },
      ),
    );
  });
});

describe('readResolvedContent', () => {
  it('returns literal LFS pointer text without re-detecting it as a pointer', () => {
    expect(readResolvedContent(utf8(POINTER))).toEqual({ kind: 'text', text: POINTER });
    expect(readResolvedContent(utf8(POINTER.trimEnd()))).toEqual({
      kind: 'text',
      text: POINTER.trimEnd(),
    });
  });

  it('normalizes CRLF and CR line endings and keeps a BOM', () => {
    expect(readResolvedContent(utf8(`${BYTE_ORDER_MARK}a\r\nb\rc\n`))).toEqual({
      kind: 'text',
      text: `${BYTE_ORDER_MARK}a\nb\nc\n`,
    });
  });

  it.each([
    ['a NUL byte', [0x61, 0x00, 0x62]],
    ['invalid UTF-8', [0x50, 0x4b, 0x03, 0x04, 0xff]],
  ])('returns binary for %s', (_case, bytes) => {
    expect(readResolvedContent(Uint8Array.from(bytes))).toEqual({ kind: 'binary' });
  });

  it.each([
    ['line breaks with spaces', (n: number) => '  \r\n'.repeat(n)],
    ['long section prefix before newline', (n: number) => `${'§1 x'.repeat(n)}\ny`],
    [
      'pointer prefix with many digits',
      (n: number) =>
        `version https://git-lfs.github.com/spec/v1\noid sha256:${SHA256}\nsize ${'9'.repeat(n)}x`,
    ],
  ])('decodes and normalizes in linear time: %s', { timeout: 0 }, (_case, build) => {
    const cpuMs = (size: number) => {
      const bytes = utf8(build(size));
      const runs: number[] = [];
      for (let run = 0; run < 5; run += 1) {
        const before = process.threadCpuUsage();
        const result = readContent(bytes);
        const { system, user } = process.threadCpuUsage(before);
        expect(result.kind).toBe('text');
        runs.push((system + user) / 1_000);
      }
      return Math.min(...runs);
    };
    const first = cpuMs(5_000);
    let last = first;
    for (let size = 10_000; size <= 320_000; size *= 2) last = cpuMs(size);
    expect(last / Math.max(first, 0.1)).toBeLessThan(256);
  });
});

describe('sliceText', () => {
  it('returns the whole text when it fits', () => {
    expect(sliceText('hello', 0, 24_000)).toEqual({ start: 0, end: 5, text: 'hello' });
  });

  it('has no next offset when the part ends exactly at the end', () => {
    expect(sliceText('hello', 0, 5)).toEqual({ start: 0, end: 5, text: 'hello' });
    expect(sliceText('hello', 3, 2)).toEqual({ start: 3, end: 5, text: 'lo' });
  });

  it('says where the next part starts while characters remain', () => {
    expect(sliceText('hello', 0, 4)).toEqual({ start: 0, end: 4, text: 'hell', nextOffset: 4 });
    expect(sliceText('hello', 1, 1)).toEqual({ start: 1, end: 2, text: 'e', nextOffset: 2 });
  });

  it('returns the rest when max_chars runs past the end', () => {
    expect(sliceText('hello', 4, Number.MAX_SAFE_INTEGER)).toEqual({ start: 4, end: 5, text: 'o' });
  });

  it.each([
    ['at the end', 'hello', 5],
    ['past the end', 'hello', 6],
    ['far past the end', 'hello', Number.MAX_SAFE_INTEGER],
    ['at the start of an empty file', '', 0],
    ['past the start of an empty file', '', 3],
  ])('returns an empty part for an offset %s', (_case, text, offset) => {
    expect(sliceText(text, offset, 10)).toEqual({ start: offset, end: offset, text: '' });
  });

  describe('a surrogate pair', () => {
    // Positions: a=0, the pair=1 and 2, b=3.
    const text = `a${EMOJI}b`;

    it('is taken whole when the part would end inside it', () => {
      expect(sliceText(text, 0, 2)).toEqual({
        start: 0,
        end: 3,
        text: `a${EMOJI}`,
        nextOffset: 3,
      });
    });

    it('is taken whole when the part would start inside it', () => {
      expect(sliceText(text, 2, 2)).toEqual({ start: 1, end: 4, text: `${EMOJI}b` });
    });

    it('is taken whole when the part holds one character of it', () => {
      expect(sliceText(text, 1, 1)).toEqual({ start: 1, end: 3, text: EMOJI, nextOffset: 3 });
      expect(sliceText(text, 2, 1)).toEqual({ start: 1, end: 3, text: EMOJI, nextOffset: 3 });
    });

    it('is taken whole at the end of the text', () => {
      expect(sliceText(`a${EMOJI}`, 2, 1)).toEqual({ start: 1, end: 3, text: EMOJI });
      expect(sliceText(`a${EMOJI}`, 0, 2)).toEqual({ start: 0, end: 3, text: `a${EMOJI}` });
    });

    it('does not move a boundary that falls between two pairs', () => {
      expect(sliceText(EMOJI + EMOJI, 0, 2)).toEqual({
        start: 0,
        end: 2,
        text: EMOJI,
        nextOffset: 2,
      });
      expect(sliceText(EMOJI + EMOJI, 2, 2)).toEqual({ start: 2, end: 4, text: EMOJI });
    });
  });

  /** Reads a text part by part, the way a caller follows next_offset. */
  function readAll(text: string, maxChars: number): string[] {
    const parts: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const part = sliceText(text, offset, maxChars);
      expect(part.start).toBe(offset);
      if (part.nextOffset !== undefined) expect(part.nextOffset).toBeGreaterThan(offset);
      parts.push(part.text);
      offset = part.nextOffset;
    }
    return parts;
  }

  it.each([1, 2, 7, 999, 24_000, 100_000])(
    'joins the parts of a recorded README back together at %i characters each',
    (maxChars) => {
      const card = readCard('long');
      expect(readAll(card, maxChars).join('')).toBe(card);
    },
  );

  it('splits a file into as many parts as its length asks for', () => {
    expect(readAll('abcdefg', 3)).toEqual(['abc', 'def', 'g']);
    expect(readAll(EMOJI.repeat(3), 1)).toEqual([EMOJI, EMOJI, EMOJI]);
    expect(readAll(EMOJI.repeat(3), 3)).toEqual([EMOJI + EMOJI, EMOJI]);
  });

  const text = fc.string({ unit: 'binary', maxLength: 60 });

  it('joins the parts of any text back together, with no pair split', async () => {
    await fc.assert(
      fc.property(text, fc.integer({ min: 1, max: 70 }), (file, maxChars) => {
        const parts = readAll(file, maxChars);
        expect(parts.join('')).toBe(file);
        for (const part of parts) {
          expect(part.isWellFormed()).toBe(true);
          expect(part.length).toBeLessThanOrEqual(maxChars + 1);
        }
      }),
      { numRuns: 1_000 },
    );
  });

  it('returns the character asked for, from any offset', async () => {
    await fc.assert(
      fc.property(text, fc.nat({ max: 80 }), fc.integer({ min: 1, max: 70 }), (file, at, size) => {
        const part = sliceText(file, at, size);
        expect(part.text.isWellFormed()).toBe(true);
        expect(part.text.length).toBe(part.end - part.start);
        if (at < file.length) {
          expect(at - part.start).toBeOneOf([0, 1]);
          expect(part.text[at - part.start]).toBe(file[at]);
        } else {
          expect(part).toEqual({ start: at, end: at, text: '' });
        }
      }),
      { numRuns: 1_000 },
    );
  });
});
