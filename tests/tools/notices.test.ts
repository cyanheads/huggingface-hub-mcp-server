/**
 * @fileoverview Tests for list notices: each fragment word for word as docs/design.md has it, their order, and the cases that get none.
 * @module tests/tools/notices.test
 */

import { describe, expect, it } from 'vitest';
import {
  EMPTY_PAGE_NOTICE,
  joinNotices,
  listFilters,
  type SearchOutcome,
  searchNotice,
  searchTrailer,
} from '@/mcp-server/tools/notices.js';
import type { ResolvedFilter } from '@/services/huggingface-hub/types.js';

const filter = (fields: Partial<ResolvedFilter>): ResolvedFilter => ({
  input: 'x',
  kind: 'library',
  otherCodes: [],
  repoType: 'model',
  status: 'listed',
  suggestions: [],
  value: 'x',
  ...fields,
});

/** A first page without rows, for a search that sent nothing. */
const EMPTY: SearchOutcome = {
  noun: 'models',
  input: {},
  appliedFilters: [],
  limitNotice: undefined,
  page: { rows: [] },
};
const FILLED = { page: { rows: [{}] } };

const noticeOf = (outcome: Partial<SearchOutcome>) => searchNotice({ ...EMPTY, ...outcome });

describe('joinNotices', () => {
  it('joins what applies with spaces, in the order given', () => {
    expect(joinNotices('One.', undefined, false, '', 'Two.')).toBe('One. Two.');
  });

  it('is undefined when nothing applies, so no notice is written', () => {
    expect(joinNotices(undefined, false, '')).toBeUndefined();
    expect(joinNotices()).toBeUndefined();
  });
});

describe('listFilters', () => {
  it('writes each filter as name=value, with one entry for each tag', () => {
    expect(
      listFilters({
        query: 'whisper turbo',
        min_parameters: 0,
        gated: false,
        license: 'apache-2.0',
        tags: ['gguf', 'region:us'],
      }),
    ).toEqual([
      'query=whisper turbo',
      'min_parameters=0',
      'gated=false',
      'license=apache-2.0',
      'tags=gguf',
      'tags=region:us',
    ]);
  });

  it('leaves out what was not sent', () => {
    expect(listFilters({ query: undefined, tags: undefined })).toEqual([]);
  });
});

describe('searchTrailer', () => {
  const { render } = searchTrailer.appliedFilters;

  it('shows filters as code spans', () => {
    expect(render(['license=apache-2.0', 'query=a`b'])).toBe(
      '**Filters:** `license=apache-2.0`, ``query=a`b``',
    );
  });

  it('says none for an unfiltered search', () => {
    expect(render([])).toBe('**Filters:** none');
  });
});

describe('searchNotice', () => {
  it('has nothing to say about a page with rows', () => {
    expect(
      noticeOf({
        ...FILLED,
        input: { query: 'a', author: 'b', base_model: 'e/f', trained_on_dataset: 'c/d' },
        appliedFilters: ['query=a', 'author=b'],
        resolved: [filter({ status: 'unlisted' }), filter({ status: 'unchecked' })],
      }),
    ).toBeUndefined();
  });

  it.each(['models', 'datasets', 'Spaces'] as const)('says that no %s matched', (noun) => {
    expect(noticeOf({ noun })).toBe(`No ${noun} matched.`);
  });

  it('says that a later page is empty, and nothing about the filters', () => {
    expect(EMPTY_PAGE_NOTICE).toBe('This page is empty: the previous page was the last.');
    expect(
      noticeOf({
        input: { cursor: 'x', query: 'a', author: 'b' },
        appliedFilters: ['query=a', 'author=b'],
        resolved: [filter({ status: 'unlisted' })],
      }),
    ).toBe('This page is empty: the previous page was the last.');
  });

  it.each([undefined, 'x'])(
    'has nothing to say about a page without rows that is not the last (cursor: %s)',
    (cursor) => {
      expect(
        noticeOf({
          input: { cursor, query: 'a' },
          appliedFilters: ['query=a', 'gated=true'],
          page: { rows: [], hubCursor: 'more' },
        }),
      ).toBeUndefined();
    },
  );

  it.each([
    [['eng'], 'Language "English" was read as en; eng is also in use.'],
    [['eng', 'enm'], 'Language "English" was read as en; eng, enm are also in use.'],
  ])('says how a shared language label was read, with rows or without (%j)', (otherCodes, text) => {
    const resolved = [filter({ kind: 'language', input: 'English', value: 'en', otherCodes })];
    expect(noticeOf({ ...FILLED, resolved })).toBe(text);
    expect(noticeOf({ input: { cursor: 'x' }, resolved })).toBe(
      `${text} This page is empty: the previous page was the last.`,
    );
  });

  it.each([
    [
      'without suggestions',
      { value: 'Model Optimizer' },
      '"Model Optimizer" is not in the Hub\'s library list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).',
    ],
    [
      'with one suggestion',
      { value: 'sentence', suggestions: ['sentence-transformers'] },
      '"sentence" is not in the Hub\'s library list, which has sentence-transformers. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).',
    ],
    [
      'with three suggestions',
      {
        value: 'text',
        kind: 'task' as const,
        repoType: 'dataset' as const,
        suggestions: ['text-classification', 'text-generation', 'text-to-speech'],
      },
      '"text" is not in the Hub\'s task list, which has text-classification, text-generation, text-to-speech. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: task).',
    ],
  ])('names an unlisted value %s', (_case, fields, text) => {
    expect(noticeOf({ resolved: [filter({ status: 'unlisted', ...fields })] })).toBe(
      `No models matched. ${text}`,
    );
  });

  it('names a value that could not be checked', () => {
    const resolved = [filter({ status: 'unchecked', kind: 'license', value: 'mitt' })];
    expect(noticeOf({ resolved })).toBe(
      'No models matched. The Hub\'s license list could not be loaded, so "mitt" was sent unchecked.',
    );
  });

  it.each([
    [{ author: 'OpenAI' }, 'author must match the namespace exactly, including case.'],
    [
      { query: 'whisper' },
      'query matches words in repository IDs, not card text; try fewer words.',
    ],
    [
      { trained_on_dataset: 'a/b' },
      'Authors type dataset IDs by hand, so try the name without its namespace.',
    ],
    [{ tags: ['MCP-Server'] }, 'tags must match exactly, including case.'],
    [
      { base_model: 'gpt2' },
      'base_model must be the current ID of the parent; hfhub_get_repo gives it for a former one.',
    ],
    [
      { uses_model: 'a/b' },
      'A Space can link a repository by a former ID, so try that spelling too.',
    ],
    [
      { uses_dataset: 'a/b' },
      'A Space can link a repository by a former ID, so try that spelling too.',
    ],
    [
      { uses_model: 'a/b', uses_dataset: 'c/d' },
      'A Space can link a repository by a former ID, so try that spelling too.',
    ],
  ])('explains an input that is easy to get wrong: %j', (input, text) => {
    expect(noticeOf({ input })).toBe(`No models matched. ${text}`);
  });

  it('suggests dropping a filter only when there are two or more', () => {
    expect(noticeOf({ appliedFilters: ['license=mit'] })).toBe('No models matched.');
    expect(noticeOf({ appliedFilters: ['license=mit', 'gated=true'] })).toBe(
      'No models matched. Filters combine with AND; drop one and search again.',
    );
  });

  it('puts every fragment in order', () => {
    expect(
      noticeOf({
        limitNotice: 'limit 5000 is above the 1000-row maximum, so 1000 was applied.',
        input: {
          author: 'a',
          query: 'b',
          base_model: 'e/f',
          tags: ['t'],
          trained_on_dataset: 'c/d',
        },
        appliedFilters: ['author=a', 'query=b'],
        resolved: [
          filter({ status: 'unchecked', kind: 'license', value: 'l' }),
          filter({ status: 'unlisted', kind: 'task', value: 't' }),
          filter({ status: 'unlisted', kind: 'library', value: 'u' }),
          filter({ kind: 'language', input: 'German', value: 'de', otherCodes: ['deu'] }),
        ],
      }),
    ).toBe(
      [
        'limit 5000 is above the 1000-row maximum, so 1000 was applied.',
        'Language "German" was read as de; deu is also in use.',
        'No models matched.',
        '"t" is not in the Hub\'s task list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: task).',
        '"u" is not in the Hub\'s library list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).',
        'The Hub\'s license list could not be loaded, so "l" was sent unchecked.',
        'author must match the namespace exactly, including case.',
        'query matches words in repository IDs, not card text; try fewer words.',
        'base_model must be the current ID of the parent; hfhub_get_repo gives it for a former one.',
        'Authors type dataset IDs by hand, so try the name without its namespace.',
        'tags must match exactly, including case.',
        'Filters combine with AND; drop one and search again.',
      ].join(' '),
    );
  });

  it('escapes caller and Hub text in every fragment that quotes it', () => {
    const text = '`a` [b](c) | <d>';
    const escaped = '\\`a\\` \\[b\\](c) \\| \\<d>';
    expect(
      noticeOf({
        resolved: [
          filter({ kind: 'language', input: text, value: text, otherCodes: [text] }),
          filter({ status: 'unlisted', value: text, suggestions: [text] }),
          filter({ status: 'unchecked', value: text }),
        ],
      }),
    ).toBe(
      [
        `Language "${escaped}" was read as ${escaped}; ${escaped} is also in use.`,
        'No models matched.',
        `"${escaped}" is not in the Hub's library list, which has ${escaped}. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).`,
        `The Hub's library list could not be loaded, so "${escaped}" was sent unchecked.`,
      ].join(' '),
    );
  });
});
