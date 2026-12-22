/**
 * @fileoverview Tests for the shared tool inputs: blanks read as unset, folded enums, lone values in place of lists, and what each input advertises and refuses.
 * @module tests/tools/schema-helpers.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { hubCursor } from '@/mcp-server/tools/cursor.js';
import {
  arxivIdInput,
  authorInput,
  blankToUndefined,
  cursorInput,
  foldEnum,
  folderPathInput,
  foldRepoType,
  gatedInput,
  languageInput,
  licenseInput,
  nameContainsInput,
  optionalFlag,
  optionalNumber,
  optionalText,
  queryInput,
  repoIdInput,
  repoTypeInput,
  revisionInput,
  sectionsInput,
  tagsInput,
  toList,
  wholeNumber,
  wordMatcher,
} from '@/mcp-server/tools/schema-helpers.js';

const BLANKS = [
  ['an empty string', ''],
  ['spaces', '   '],
  ['a tab and a line break', '\t\n'],
  ['a no-break space', String.fromCharCode(0xa0)],
] as const;

/** An input as `tools/list` carries it, without its description. */
function advertised(input: z.ZodType): { required: boolean; schema: object } {
  const { properties, required = [] } = JSON.parse(
    JSON.stringify(z.toJSONSchema(z.object({ field: input }), { io: 'input' })),
  );
  const { description, ...schema } = properties.field;
  expect(description).toMatch(/\S/);
  return { required: required.includes('field'), schema };
}

describe('blankToUndefined', () => {
  it.each(BLANKS)('reads %s as unset', (_case, blank) => {
    expect(blankToUndefined(blank)).toBeUndefined();
  });

  it('trims other text', () => {
    expect(blankToUndefined('  a b \n')).toBe('a b');
  });

  it.each([0, false, null, undefined])('leaves %j alone', (value) => {
    expect(blankToUndefined(value)).toBe(value);
  });
});

describe('foldEnum', () => {
  const fold = foldEnum(['question_answering', '1K<n<10K', 'trending'], { hot: 'trending' });

  it.each([
    ['trending', 'trending'],
    ['Trending', 'trending'],
    ['  TRENDING ', 'trending'],
    ['Question Answering', 'question_answering'],
    ['question-answering', 'question_answering'],
    ['questionanswering', 'question_answering'],
    ['question _- answering', 'question_answering'],
    ['1k < n < 10k', '1K<n<10K'],
    ['Hot', 'trending'],
  ])('reads %j as %j', (written, option) => {
    expect(fold(written)).toBe(option);
  });

  it.each(BLANKS)('reads %s as unset', (_case, blank) => {
    expect(fold(blank)).toBeUndefined();
  });

  it('passes on what names no option, so the enum refuses it by its own text', () => {
    expect(fold(' Newest ')).toBe('Newest');
    expect(fold('__proto__')).toBe('__proto__');
    expect(fold('constructor')).toBe('constructor');
    expect(fold(7)).toBe(7);
    expect(fold(null)).toBeNull();
  });

  it('puts an option before an alias of the same name', () => {
    expect(foldEnum(['a', 'b'], { A: 'b' })('a')).toBe('a');
  });
});

describe('optionalNumber', () => {
  const count = optionalNumber(wholeNumber(0).optional());

  it('advertises the number alone', () => {
    expect(advertised(count.describe('Rows.'))).toEqual({
      required: false,
      schema: { type: 'integer', minimum: 0 },
    });
  });

  it.each(BLANKS)('reads %s as unset', (_case, blank) => {
    expect(count.parse(blank)).toBeUndefined();
  });

  it.each([
    [25, 25],
    ['25', 25],
    [' 7000000000 ', 7_000_000_000],
    ['0', 0],
  ])('reads %j as a number', (written, value) => {
    expect(count.parse(written)).toBe(value);
  });

  it.each(['7B', '1e3', '0x10', '1,000', '-1', '2.5', 'Infinity', true, null, [1]])(
    'refuses %j',
    (value) => {
      expect(count.safeParse(value).success).toBe(false);
    },
  );
});

describe('optionalFlag', () => {
  const flag = optionalFlag(z.boolean().default(false));

  it('advertises the boolean alone', () => {
    expect(advertised(flag.describe('Whether.'))).toEqual({
      required: false,
      schema: { type: 'boolean', default: false },
    });
  });

  it.each(BLANKS)('reads %s as unset', (_case, blank) => {
    expect(flag.parse(blank)).toBe(false);
  });

  it.each([
    [true, true],
    ['true', true],
    [' True ', true],
    ['false', false],
    ['FALSE', false],
  ])('reads %j as %j', (written, value) => {
    expect(flag.parse(written)).toBe(value);
  });

  it.each(['yes', '1', 1, 0, null])('refuses %j, which could mean something else', (value) => {
    expect(flag.safeParse(value).success).toBe(false);
  });
});

describe('toList', () => {
  it.each([
    ['a lone string', 'gguf', ['gguf']],
    ['a lone string with spaces around it', ' gguf ', ['gguf']],
    ['a lone number', 5, [5]],
    ['zero', 0, [0]],
    ['a list', ['a', 'b'], ['a', 'b']],
    ['a list with blanks in it', ['', 'a', '  ', undefined, 'b '], ['a', 'b']],
    ['text with a comma, which one tag may hold', 'a,b', ['a,b']],
    ['a line break in an item as a space', ['a\n b'], ['a b']],
  ])('reads %s', (_case, value, list) => {
    expect(toList(value)).toEqual(list);
  });

  it.each([
    ['a blank', ' '],
    ['an empty list', []],
    ['a list of blanks', ['', '  ']],
    ['undefined', undefined],
  ])('reads %s as unset', (_case, value) => {
    expect(toList(value)).toBeUndefined();
  });

  it('leaves a stringified list for the framework to parse', () => {
    expect(toList('["a","b"]')).toBe('["a","b"]');
  });

  it.each([true, null])('leaves %j for the schema to refuse', (value) => {
    expect(toList(value)).toBe(value);
  });
});

describe('optional text inputs', () => {
  const INPUTS = [
    ['query', queryInput, 200],
    ['author', authorInput, 96],
    ['name_contains', nameContainsInput, 200],
    ['arxiv_id', arxivIdInput, 300],
    ['license', licenseInput, 200],
    ['language', languageInput, 200],
    ['cursor', cursorInput, 6_000],
  ] as const;

  it.each(INPUTS)('%s is optional, with its length limit advertised', (_name, input, maxLength) => {
    expect(advertised(input)).toEqual({
      required: false,
      schema: { type: 'string', maxLength },
    });
  });

  it.each(INPUTS)('%s takes text as long as its limit and no longer', (_name, input, maxLength) => {
    const longest = 'x'.repeat(maxLength);
    expect(input.parse(` ${longest} `)).toBe(longest);
    expect(input.safeParse(`${longest}x`).success).toBe(false);
  });

  it('cursor takes the longest one a list can give', () => {
    const longest = hubCursor('hfhub_search_models', {}).write('a'.repeat(4_096));
    expect(cursorInput.parse(longest)).toBe(longest);
  });

  it.each(INPUTS)('%s reads a blank as unset and trims the rest', (_name, input) => {
    for (const [, blank] of BLANKS) expect(input.parse(blank)).toBeUndefined();
    expect(input.parse(undefined)).toBeUndefined();
    expect(input.parse(' some text ')).toBe('some text');
  });

  it.each(INPUTS)('%s reads a line break or a run of spaces as one space', (_name, input) => {
    expect(input.parse('some\r\n text\t\there')).toBe('some text here');
  });

  it('counts the length limit after trimming', () => {
    const text = optionalText(5);
    expect(text.parse('  abcde  ')).toBe('abcde');
    expect(text.safeParse('abcdef').success).toBe(false);
  });
});

describe('wholeNumber', () => {
  it('advertises its minimum and no maximum', () => {
    const count = wholeNumber(0).optional().describe('Count.');
    expect(advertised(count)).toEqual({
      required: false,
      schema: { type: 'integer', minimum: 0 },
    });
  });

  it.each([-1, 0.5])('refuses %d', (value) => {
    expect(wholeNumber(0).safeParse(value).success).toBe(false);
  });
});

describe('repo_type', () => {
  it('is required and advertises the canonical names', () => {
    expect(advertised(repoTypeInput)).toEqual({
      required: true,
      schema: { type: 'string', enum: ['model', 'dataset', 'space'] },
    });
  });

  it.each([
    ['model', 'model'],
    ['Models', 'model'],
    ['Dataset', 'dataset'],
    ['datasets', 'dataset'],
    [' SPACES ', 'space'],
  ])('reads %j as %j', (written, type) => {
    expect(repoTypeInput.parse(written)).toBe(type);
  });

  it.each(['', 'repo', 'kernel', undefined])('refuses %j', (value) => {
    expect(repoTypeInput.safeParse(value).success).toBe(false);
  });

  it('folds for an enum of fewer types too', () => {
    const input = z.preprocess(foldRepoType, z.enum(['model', 'dataset']));
    expect(input.parse('Datasets')).toBe('dataset');
    expect(input.safeParse('Spaces').success).toBe(false);
  });
});

describe('repo_id', () => {
  it('is a required string that the handler reads', () => {
    expect(advertised(repoIdInput)).toEqual({ required: true, schema: { type: 'string' } });
    expect(repoIdInput.safeParse(undefined).success).toBe(false);
  });
});

describe('revision', () => {
  it('is optional and advertises main', () => {
    expect(advertised(revisionInput)).toEqual({
      required: false,
      schema: { type: 'string', default: 'main' },
    });
  });

  it.each([undefined, '', '  '])('reads %j as main', (value) => {
    expect(revisionInput.parse(value)).toBe('main');
  });

  it('keeps another revision, trimmed', () => {
    expect(revisionInput.parse(' refs/convert/parquet ')).toBe('refs/convert/parquet');
  });
});

describe('path of a folder', () => {
  it('is an optional string', () => {
    expect(advertised(folderPathInput)).toEqual({ required: false, schema: { type: 'string' } });
  });

  it.each([undefined, '', '  ', '/', ' / ', '\t/\r\n', `${String.fromCharCode(0xa0)}/`])(
    'reads %j as the root',
    (value) => {
      expect(folderPathInput.parse(value)).toBeUndefined();
    },
  );

  it.each(['data/', '/data', ' data', '//', '..'])(
    'leaves %j for the handler to check',
    (value) => {
      expect(folderPathInput.parse(value)).toBe(value);
    },
  );

  it('leaves a name after a very long run of spaces for the handler too', () => {
    const path = `${' '.repeat(100_000)}data`;
    expect(folderPathInput.parse(path)).toBe(path);
  });
});

describe('sections', () => {
  it('is an optional list of whole numbers without a maximum', () => {
    expect(advertised(sectionsInput)).toEqual({
      required: false,
      schema: { type: 'array', maxItems: 100, items: { type: 'integer', minimum: 0 } },
    });
  });

  it.each([
    ['a lone number', 3, [3]],
    ['a lone number sent as text', '3', [3]],
    ['numbers sent as text', ['0', 2, '14'], [0, 2, 14]],
    ['blanks among numbers', ['', 1], [1]],
  ])('reads %s', (_case, value, sections) => {
    expect(sectionsInput.parse(value)).toEqual(sections);
  });

  it.each([undefined, '', [], ['']])('reads %j as unset', (value) => {
    expect(sectionsInput.parse(value)).toBeUndefined();
  });

  it.each([
    ['a negative number', [-1]],
    ['a negative number sent as text', '-1'],
    ['a fraction', [1.5]],
    ['a heading', ['Usage']],
  ])('refuses %s', (_case, value) => {
    expect(sectionsInput.safeParse(value).success).toBe(false);
  });

  it('takes 100 sections and refuses 101', () => {
    const sections = Array.from({ length: 101 }, (_, index) => index);
    expect(sectionsInput.parse(sections.slice(0, 100))).toHaveLength(100);
    expect(sectionsInput.safeParse(sections).success).toBe(false);
  });
});

describe('tags', () => {
  const tags = tagsInput.describe('Tags.');

  it('is an optional list of up to 10, each with its length limit', () => {
    expect(advertised(tags)).toEqual({
      required: false,
      schema: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 300 } },
    });
  });

  it('takes tags that hold the longest repository ID, and none over 300 characters', () => {
    const name = 'x'.repeat(96);
    const longest = `base_model:quantized:${name}/${name}`;
    expect(tags.parse([longest, 'x'.repeat(300)])).toEqual([longest, 'x'.repeat(300)]);
    expect(tags.safeParse(['gguf', 'x'.repeat(301)]).success).toBe(false);
    expect(tags.safeParse('x'.repeat(301)).success).toBe(false);
  });

  it('keeps a tag as written, inner case and spaces included', () => {
    expect(tags.parse([' License: X ', 'custom_code'])).toEqual(['License: X', 'custom_code']);
  });

  it('counts 10 after blanks are dropped', () => {
    const ten = Array.from({ length: 10 }, (_, index) => `tag-${index}`);
    expect(tags.parse(['', ...ten, ' '])).toEqual(ten);
    expect(tags.safeParse([...ten, 'one-more']).success).toBe(false);
  });
});

describe('gated', () => {
  it('is an optional boolean', () => {
    expect(advertised(gatedInput)).toEqual({ required: false, schema: { type: 'boolean' } });
  });
});

describe('wordMatcher', () => {
  it.each([
    ['a word of the value', 'nb', ['nb', 'Norwegian']],
    ['a word of the label', 'norwegian', ['nb', 'Norwegian']],
    ['part of a word', 'weg', ['nb', 'Norwegian']],
    ['any case', 'NORWEGIAN', ['nb', 'Norwegian']],
    ['words in another order', 'answering question', ['question-answering', 'QA']],
    ['one word in the value and one in the label', 'nb norwegian', ['nb', 'Norwegian']],
    [
      'a filter without the accents of the text',
      'maori',
      ['mi', `M${String.fromCharCode(0x101)}ori`],
    ],
    ['a filter with accents the text lacks', `bokm${String.fromCharCode(0xe5)}l`, ['nb', 'Bokmal']],
    [
      'an accent written as its own character',
      `bokma${String.fromCharCode(0x30a)}l`,
      [`Bokm${String.fromCharCode(0xe5)}l`],
    ],
    ['runs of spaces', '  nb   norwegian ', ['nb', 'Norwegian']],
  ])('matches %s', (_case, filter, texts) => {
    expect(wordMatcher(filter)(...texts)).toBe(true);
  });

  it.each([
    ['one word is missing', 'norwegian nynorsk', ['nb', 'Norwegian']],
    ['a word spans two texts', 'nbnor', ['nb', 'nor']],
    ['nothing is close', 'zulu', ['nb', 'Norwegian']],
    ['the filter would match as a pattern', 'n.', ['nb', 'Norwegian']],
  ])('does not match when %s', (_case, filter, texts) => {
    expect(wordMatcher(filter)(...texts)).toBe(false);
  });
});
