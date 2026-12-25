/**
 * @fileoverview Tests for the plain forms of pasted text: every dash and quote Unicode knows, what is kept as written, accents, and time that grows with the length of the text and no faster.
 * @module tests/services/huggingface-hub/plain-text.test
 */

import { describe, expect, it } from 'vitest';
import {
  hasLetterOrDigit,
  plainQuotes,
  plainValue,
  plainWords,
  withoutAccents,
} from '@/services/huggingface-hub/plain-text.js';

/** Every character with a property. The sizes below are those of the Unicode version the validated runtimes share, so a pattern that matched nothing would fail. */
const charactersOf = (property: RegExp): string[] =>
  Array.from({ length: 0x110000 }, (_, code) => code)
    .filter((code) => code < 0xd800 || code > 0xdfff)
    .map((code) => String.fromCodePoint(code))
    .filter((character) => property.test(character));

const DASHES = charactersOf(/^\p{Dash}$/u);
const QUOTES = charactersOf(/^\p{Quotation_Mark}$/u);

describe('dashes and quotes', () => {
  it('are the ones Unicode lists, the plain ones included', () => {
    expect(DASHES.length).toBeGreaterThanOrEqual(31);
    expect(QUOTES.length).toBeGreaterThanOrEqual(30);
    expect(DASHES).toEqual(expect.arrayContaining(['-', '\u2010', '\u2011', '\u2014', '\u2212']));
    expect(QUOTES).toEqual(expect.arrayContaining(['"', "'", '\u2019', '\u201c', '\u00ab']));
  });

  it('become a hyphen, a straight quote, or nothing, each one of them', () => {
    expect(DASHES.map((dash) => plainValue(`a${dash}b`))).toEqual(DASHES.map(() => 'a-b'));
    expect(DASHES.map((dash) => plainWords(`a${dash}b`))).toEqual(DASHES.map(() => 'a-b'));
    expect(QUOTES.map((quote) => plainValue(`${quote}a b${quote}`))).toEqual(
      QUOTES.map(() => 'a b'),
    );
    expect(QUOTES.map((quote) => plainWords(`a${quote}b`))).toEqual(QUOTES.map(() => 'ab'));
    expect(QUOTES.map((quote) => plainQuotes(`a${quote}b`))).toEqual(QUOTES.map(() => "a'b"));
  });
});

describe('plainValue', () => {
  it.each([
    ['a pair of quotes of two shapes', '\u201copenai\u201d', 'openai'],
    ['a pair that opens low', '\u201eopenai\u201c', 'openai'],
    ['spaces inside the quotes', '\u00ab openai \u00bb', 'openai'],
    ['a dash inside the quotes', '"sentence\u2011transformers"', 'sentence-transformers'],
    ['a line break inside the quotes', '"a\nb"', 'a\nb'],
  ])('drops %s', (_case, text, plain) => {
    expect(plainValue(text)).toBe(plain);
  });

  it.each([
    ['a quote inside', 'open"ai'],
    ['a quote at the start alone', '\u201copenai'],
    ['a quote at the end alone', "K'iche'"],
    ['plain text', 'openai/whisper-large-v3'],
    ['accents', 'Norwegian Bokm\u00e5l'],
    ['a backtick, which is no quote', '`a`'],
  ])('keeps %s', (_case, text) => {
    expect(plainValue(text)).toBe(text);
  });
});

describe('plainWords', () => {
  it.each([
    ['quotes around one word', '\u201cwhisper\u201d large', 'whisper large'],
    ['an apostrophe', 'openai\u2019s whisper', 'openais whisper'],
    ['a quote that stands alone', 'whisper " large', 'whisper large'],
    ['a dash that stands alone', 'whisper \u2013 large', 'whisper - large'],
    ['spaces inside the quotes', '" whisper "', 'whisper'],
  ])('reads %s', (_case, text, plain) => {
    expect(plainWords(text)).toBe(plain);
  });

  it('keeps accents', () => {
    expect(plainWords('whisp\u00e9r')).toBe('whisp\u00e9r');
  });
});

describe('hasLetterOrDigit', () => {
  it.each([
    'whisper',
    'C++',
    'llama -',
    '...7',
    '\u0967',
    '\u65e5\u672c',
    '\u0e44\u0e17\u0e22',
    '\ud835\udc00',
    '\u00bd',
  ])('finds one of any script in %j', (text) => {
    expect(hasLetterOrDigit(text)).toBe(true);
  });

  it.each([
    '',
    ' ',
    '...',
    '- _ /',
    '???',
    '\u3002\u3001',
    '\u060c',
    '\u2026',
    '+=$',
    '\ud83e\udd17',
    '\u200b',
    '\u0301',
  ])('finds none in %j', (text) => {
    expect(hasLetterOrDigit(text)).toBe(false);
  });

  it('finds none in any dash or quote', () => {
    expect([...DASHES, ...QUOTES].filter(hasLetterOrDigit)).toEqual([]);
  });
});

describe('text without a letter or a digit', () => {
  it.each(['\u2013', '\u2014', '-', '\u201c\u201d', '""', '"', '\u201c\u2013\u201d', '"_"', ''])(
    'stays as written: %j',
    (text) => {
      expect(plainValue(text)).toBe(text);
      expect(plainWords(text)).toBe(text);
    },
  );

  it.each(['\u201c7\u201d', '\u201c\u0967\u201d', '\u201c\u65e5\u201d'])(
    'but one is enough, of any script: %j',
    (text) => {
      expect(plainValue(text)).toBe(text.slice(1, -1));
      expect(plainWords(text)).toBe(text.slice(1, -1));
    },
  );
});

describe('plainQuotes', () => {
  it('reads the letter some language names have for an apostrophe as one', () => {
    expect(plainQuotes('Gwich\u02bcin')).toBe("Gwich'in");
  });
});

describe('withoutAccents', () => {
  it.each([
    ['a composed letter', 'M\u0101ori', 'Maori'],
    ['an accent of its own', 'Ma\u0304ori', 'Maori'],
    ['several on one letter', 'Ti\u1ebfng Vi\u1ec7t', 'Tieng Viet'],
    ['a capital whose small form has a mark', '\u0130stanbul', 'Istanbul'],
    ['a letter that is no accented one', '\u00f8 \u0142 \u01c0', '\u00f8 \u0142 \u01c0'],
    ['a Hangul syllable, in its parts', '\ud55c', '\u1112\u1161\u11ab'],
  ])('reads %s', (_case, text, plain) => {
    expect(withoutAccents(text)).toBe(plain);
  });
});

describe('a very long text', () => {
  /** CPU milliseconds of the fastest of several runs. */
  function fastest(run: () => unknown): number {
    const times = Array.from({ length: 5 }, () => {
      const start = process.threadCpuUsage();
      run();
      const { system, user } = process.threadCpuUsage(start);
      return (system + user) / 1_000;
    });
    return Math.min(...times);
  }

  const reads = { plainQuotes, plainValue, plainWords, withoutAccents };
  const inputs: [string, (length: number) => string][] = [
    ['marks out of their order', (length) => `a${'\u0301\u0323'.repeat(length / 2)}`],
    ['one quote and no other', (length) => `"${'a '.repeat(length / 2)}`],
    ['quotes', (length) => '"'.repeat(length)],
    ['dashes', (length) => '\u2013'.repeat(length)],
    ['spaces between two quotes', (length) => `"a${' '.repeat(length)}b"`],
  ];

  it.each(inputs)('takes time in proportion to its length: %s', { timeout: 0 }, (_case, textOf) => {
    for (const [name, read] of Object.entries(reads)) {
      const sizes = Array.from({ length: 7 }, (_, step) => 20_000 * 2 ** step);
      const times = sizes.map((size) => {
        const text = textOf(size);
        return fastest(() => read(text));
      });
      // 64 times the length: 64 times the time when linear, 4,096 when quadratic.
      const ratio = (times.at(-1) ?? 0) / Math.max(times[0] ?? 0, 0.05);
      expect(ratio, `${name}: ${times.join(', ')} ms`).toBeLessThan(256);
    }
  });
});
