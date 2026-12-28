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
  filterByWords,
  foldEnum,
  folderPathInput,
  foldRepoType,
  gatedInput,
  languageInput,
  latinQueryInput,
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
    ['dataset or Space query', latinQueryInput, 200],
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

  it.each([
    ['whisper\u2011large', 'whisper-large'],
    ['whisper\n\u2013 large', 'whisper - large'],
    ['\u201cwhisper\u201d', 'whisper'],
    ['"whisper" large', 'whisper large'],
    ['openai\u2019s \u201cwhisper\u2011large\u201d', 'openais whisper-large'],
    ['whisp\u00e9r', 'whisp\u00e9r'],
    // Without its quotes this would read as unset, a search for everything. The search tools refuse both.
    ['\u201c\u201d', '\u201c\u201d'],
    ['\u2013', '\u2013'],
  ])('query reads %j as %j', (text, plain) => {
    expect(queryInput.parse(text)).toBe(plain);
  });

  it.each([
    ['sentence\u2011transformers', 'sentence-transformers'],
    ['\u201copenai\u201d', 'openai'],
    ['"sentence\u2013transformers"', 'sentence-transformers'],
    ['huggingface.co/01-ai/', '01-ai'],
    ['https://huggingface.co/a.git#tab', 'a.git'],
    ['HF.CO/a_b.c?tab=datasets', 'a_b.c'],
    ['https://www.huggingface.co/Case/', 'Case'],
    ['hf.co/a–b/#top', 'a-b'],
    ['account/', 'account'],
    ['“openai”/', 'openai'],
    ['“openai/”', 'openai'],
    ['www.hf.co/Example', 'Example'],
    ['open"ai', 'open"ai'],
    ['\u201c\u201d', '\u201c\u201d'],
    ['\u2013', '\u2013'],
  ])('author reads %j as %j', (text, plain) => {
    expect(authorInput.parse(text)).toBe(plain);
  });

  it.each([
    ['apache\u20112.0', 'apache-2.0'],
    ['\u201cJapanese\u201d', 'Japanese'],
    ['K\u2019iche\u2019', "K'iche'"],
    ['Gwich\u02bcin', "Gwich'in"],
    ['"Norwegian" Nynorsk', "'Norwegian' Nynorsk"],
    ['\u2013', '\u2013'],
  ])('name_contains reads %j as %j', (text, plain) => {
    expect(nameContainsInput.parse(text)).toBe(plain);
  });

  it('counts the length limit without the quotes', () => {
    const longest = 'x'.repeat(200);
    expect(queryInput.parse(`"${longest}"`)).toBe(longest);
    expect(queryInput.safeParse(`"${longest}x"`).success).toBe(false);
  });

  it('folds Latin accents alone before the dataset and Space length check', () => {
    const mixed = 'नमस्ते 한글 が か\u3099 й и\u0306';
    expect(latinQueryInput.parse(`${mixed}–“fíneweb”`)).toBe(`${mixed}-fineweb`);
    expect(latinQueryInput.parse('a\u0301'.repeat(200))).toBe('a'.repeat(200));
    expect(latinQueryInput.safeParse('á'.repeat(201)).success).toBe(false);
    expect(latinQueryInput.parse('\u0301')).toBe('\u0301');
  });

  it('counts only the namespace in a pasted profile', () => {
    const name = 'x'.repeat(96);
    expect(authorInput.parse(`“https://huggingface.co/${name}/?tab=models#x”`)).toBe(name);
    expect(authorInput.safeParse(`hf.co/${name}x`).success).toBe(false);
  });

  it.each([
    ['a filter value', licenseInput, '\u201capache\u20112.0\u201d'],
    ['a language', languageInput, 'K\u2019iche\u2019'],
    ['an arXiv ID', arxivIdInput, '\u201c2401.12345\u201d'],
    ['a tag', tagsInput, ['\u201ca\u2013b\u201d']],
    ['a revision', revisionInput, 'release\u20131'],
    ['a path', folderPathInput, '\u201cdata\u201d/v\u20132'],
  ])('leaves %s as written', (_case, input, text) => {
    expect(input.parse(text)).toEqual(text);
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
      schema: { type: 'array', items: { type: 'integer', minimum: 0 } },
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

  it('keeps valid indices beyond the first 100 and validates every element', () => {
    const sections = Array.from({ length: 101 }, (_, index) => index);
    expect(sectionsInput.parse(sections.slice(0, 100))).toHaveLength(100);
    expect(sectionsInput.parse(sections)).toEqual(sections);
    expect(sectionsInput.safeParse([...sections, 2.5]).success).toBe(false);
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

describe('filterByWords', () => {
  /** The rows that match, each row being its own texts. */
  const matching = (filter: string, ...rows: string[][]) =>
    filterByWords(rows, filter, (texts) => texts);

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
    ['a dash of another shape', 'apache\u20112.0', ['apache-2.0']],
    ['a dash of another shape in the text', 'release-1', ['release\u20131']],
    ['an apostrophe of another shape', 'k\u2019iche', ['quc', "K'iche'"]],
    ['an apostrophe of another shape in the text', "gwich'in", ['gwi', 'Gwich\u02bcin']],
    ['a quoted word', '"norwegian" nb', ['nb', 'Norwegian']],
    ['quoted words', '\u201cNorwegian Nynorsk\u201d nn', ['nn', 'Norwegian Nynorsk']],
    ['a word that lacks the apostrophe of the text', 'kiche', ['quc', "K'iche'"]],
    ['a quote of the text', '\u201dfinal\u201d', ['v2-"final"']],
  ])('matches %s', (_case, filter, texts) => {
    expect(matching(filter, texts, ['none of it'])).toEqual([texts]);
  });

  it.each([
    ['one word is missing', 'norwegian nynorsk', ['nb', 'Norwegian']],
    ['a word spans two texts', 'nbnor', ['nb', 'nor']],
    ['nothing is close', 'zulu', ['nb', 'Norwegian']],
    ['the filter would match as a pattern', 'n.', ['nb', 'Norwegian']],
    ['the filter is quotes alone', '\u201c\u201d', ['nb', 'Norwegian']],
    ['one word is quotes alone', 'nb "', ['nn', 'Norwegian']],
  ])('does not match when %s', (_case, filter, texts) => {
    expect(matching(filter, texts)).toEqual([]);
  });

  it('leaves quotes out only when nothing matches with them', () => {
    const rows = [['Mbe\u2019'], ['Mbere'], ["K'iche'"]];
    expect(matching("mbe'", ...rows)).toEqual([['Mbe\u2019']]);
    expect(matching("'", ...rows)).toEqual([['Mbe\u2019'], ["K'iche'"]]);
    expect(matching("'mbe'", ...rows)).toEqual([['Mbe\u2019'], ['Mbere']]);
  });

  it('keeps the order of the rows', () => {
    expect(matching('b', ['b2'], ['a'], ['b1'])).toEqual([['b2'], ['b1']]);
  });
});
