/**
 * @fileoverview Tests for the one-line type of a dataset column and the class labels in it: every feature type the `datasets` library publishes, both older spellings of a list, features of no known form, and nesting past the first level. The forms come from the library's own source and from recorded answers of the dataset viewer.
 * @module tests/services/huggingface-hub/feature-type.test
 */

import { describe, expect, it } from 'vitest';
import { describeColumn } from '@/services/huggingface-hub/feature-type.js';

const text = { dtype: 'string', _type: 'Value' };
const int = { dtype: 'int32', _type: 'Value' };
const label = (...names: unknown[]) => ({ names, _type: 'ClassLabel' });
const typeOf = (feature: unknown) => describeColumn('c', feature).type;

describe('the type of a column', () => {
  it.each<[string, unknown]>([
    // Values.
    ['string', text],
    ['timestamp[us, tz=UTC]', { dtype: 'timestamp[us, tz=UTC]', _type: 'Value' }],
    ['decimal128(20, 10)', { dtype: 'decimal128(20, 10)', _type: 'Value' }],
    ['null', { dtype: 'null', _type: 'Value' }],
    ['class label', label('a', 'b')],
    // Media.
    ['image', { _type: 'Image' }],
    ['image', { mode: null, decode: false, _type: 'Image' }],
    ['image (RGB)', { mode: 'RGB', _type: 'Image' }],
    ['audio', { _type: 'Audio' }],
    ['audio (16000 Hz)', { sampling_rate: 16_000, _type: 'Audio' }],
    ['video', { _type: 'Video' }],
    ['pdf', { _type: 'Pdf' }],
    ['mesh', { _type: 'Mesh' }],
    ['nifti', { _type: 'Nifti' }],
    ['json', { _type: 'Json' }],
    ['biological sequence (fasta)', { format: 'fasta', _type: 'BioSequence' }],
    ['biological structure (pdb)', { format: 'pdb', _type: 'BioStructure' }],
    // Lists, in every spelling.
    ['list<string>', { feature: text, _type: 'List' }],
    ['list<string>', { feature: text, length: -1, _type: 'List' }],
    ['list<int32, 4 items>', { feature: int, length: 4, _type: 'List' }],
    ['list<int32, 0 items>', { feature: int, length: 0, _type: 'List' }],
    ['large_list<string>', { feature: text, _type: 'LargeList' }],
    ['list<string>', { feature: text, length: -1, _type: 'Sequence' }],
    ['list<string>', [text]],
    // Structs.
    ['struct<text: list<string>, start: list<int32>>', { text: [text], start: [int] }],
    ['struct<>', {}],
    ['struct<_type: string>', { _type: text }],
    [
      'struct<S&P 500: int32, "a: b": string, " c": string>',
      { 'S&P 500': int, 'a: b': text, ' c': text },
    ],
    // A sequence of structs is read as a struct of lists, unless every field is a list.
    [
      'struct<a: list<string, 3 items>, b: list<list<int32>, 3 items>>',
      { feature: { a: text, b: { feature: int, _type: 'List' } }, length: 3, _type: 'Sequence' },
    ],
    [
      'list<struct<a: list<string>, b: list<int32>>>',
      {
        feature: { a: { feature: text, _type: 'List' }, b: { feature: int, _type: 'Sequence' } },
        _type: 'Sequence',
      },
    ],
    // Arrays and translations.
    ['array<float32, 3x48x48>', { shape: [3, 48, 48], dtype: 'float32', _type: 'Array3D' }],
    ['array<int32, ?x2>', { shape: [null, 2], dtype: 'int32', _type: 'Array2D' }],
    ['translation<en, fr>', { languages: ['en', 'fr'], _type: 'Translation' }],
    [
      'translation<any of ar, de>',
      { languages: ['ar', 'de'], num_languages: 2, _type: 'TranslationVariableLanguages' },
    ],
    ['translation<any of ?>', { languages: null, _type: 'TranslationVariableLanguages' }],
    // Past the second level.
    [
      'list<struct<box: list<list<int32, 4 items>>, by: struct<who: string>>>',
      {
        feature: { box: [{ feature: int, length: 4, _type: 'List' }], by: { who: text } },
        _type: 'List',
      },
    ],
    // A type of a later library keeps its own name, and what is no feature is unknown.
    ['Hologram', { depth: 3, _type: 'Hologram' }],
    ['unknown', { _type: 'Value' }],
    ['unknown', null],
    ['unknown', 'string'],
    ['list<unknown>', []],
  ])('is %s', (type, feature) => {
    expect(typeOf(feature)).toBe(type);
  });

  it('shows 24 levels and marks what lies below, however deep that goes', () => {
    const nested = (levels: number) => {
      let feature: unknown = text;
      for (let level = 1; level < levels; level += 1) feature = [feature];
      return feature;
    };
    expect(typeOf(nested(24))).toBe(`${'list<'.repeat(23)}string${'>'.repeat(23)}`);
    expect(typeOf(nested(25))).toBe(`${'list<'.repeat(24)}…${'>'.repeat(24)}`);
    expect(typeOf(nested(200_000))).toBe(`${'list<'.repeat(24)}…${'>'.repeat(24)}`);
  });

  it('leaves out no field of a wide struct', () => {
    const fields = Object.fromEntries(
      Array.from({ length: 50_000 }, (_, index) => [`f${index}`, int]),
    );
    const type = typeOf([fields]);
    expect(type.startsWith('list<struct<f0: int32, f1: int32, ')).toBe(true);
    expect(type.endsWith(', f49999: int32>>')).toBe(true);
    expect(type.match(/int32/g)).toHaveLength(50_000);
  });
});

describe('class labels', () => {
  it('are found at every level, each with its path and all its names', () => {
    const { labels } = describeColumn('objects', {
      feature: { category: label('cat', 'dog'), parts: [{ kind: label('ear') }], id: int },
      _type: 'List',
    });
    expect(labels).toEqual([
      { column: 'objects.category', names: ['cat', 'dog'] },
      { column: 'objects.parts.kind', names: ['ear'] },
    ]);
  });

  it('carry the name of the column when they are the column, alone or in a list', () => {
    expect(describeColumn('label', label('no', 'yes')).labels).toEqual([
      { column: 'label', names: ['no', 'yes'] },
    ]);
    expect(describeColumn('ner_tags', [label('O', 'B-PER')])).toEqual({
      type: 'list<class label>',
      labels: [{ column: 'ner_tags', names: ['O', 'B-PER'] }],
    });
  });

  it('keep the place of a name that is not text, since its place is its number', () => {
    expect(describeColumn('c', label('a', 1, null, 'd')).labels[0]?.names).toEqual([
      'a',
      '1',
      'null',
      'd',
    ]);
  });

  it('are absent when the names are, and complete when there are 20,819', () => {
    expect(describeColumn('c', { names: null, _type: 'ClassLabel' })).toEqual({
      type: 'class label',
      labels: [],
    });
    const names = Array.from({ length: 20_819 }, (_, index) => `issue ${index}`);
    expect(describeColumn('c', label(...names)).labels[0]?.names).toHaveLength(20_819);
  });
});
