/**
 * @fileoverview Tests for list notices: each fragment word for word as docs/design.md has it, their order, and the cases that get none.
 * @module tests/tools/notices.test
 */

import { describe, expect, it } from 'vitest';
import {
  EMPTY_PAGE_NOTICE,
  joinNotices,
  listFilters,
  type NameChecks,
  type SearchOutcome,
  sdkNotice,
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

describe('sdkNotice', () => {
  it('counts only known differences, across the whole page', () => {
    expect(sdkNotice('static', [{ sdk: 'docker' }])).toBe(
      '1 of 1 Space here carries the static tag but is built with another SDK. Check sdk on each row.',
    );
    expect(
      sdkNotice(
        'static',
        Array.from({ length: 1000 }, (_, i) => (i === 999 ? { sdk: 'docker' } : {})),
      ),
    ).toContain('1 of 1000 Spaces');
    expect(sdkNotice(undefined, [{ sdk: 'docker' }])).toBeUndefined();
    expect(sdkNotice('docker', [{}, { sdk: 'docker' }])).toBeUndefined();
    expect(sdkNotice('docker', [])).toBeUndefined();
  });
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
        input: { query: 'a', author: 'b', inference_provider: 'groq' },
        names: { base_model: { status: 'missing', sent: 'e/f' } },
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

  const language = (fields: Partial<ResolvedFilter>) => filter({ kind: 'language', ...fields });
  const LOOKUP = 'with hfhub_lookup_vocabulary (repo_type: model, kind: language).';

  it.each<[string, Partial<ResolvedFilter>, string]>([
    [
      'a code that shares its label',
      { input: 'fas', value: 'fas', givenCode: 'named', otherCodes: ['fa'] },
      'Language fas is also tagged fa, so search that code too for a complete list.',
    ],
    [
      'a code that shares its label with several',
      { input: 'FA', value: 'fa', givenCode: 'named', otherCodes: ['fas', 'per'] },
      'Language fa is also tagged fas, per, so search those codes too for a complete list.',
    ],
    [
      'a code without a name',
      { input: 'jp', value: 'jp', givenCode: 'nameless' },
      `The Hub lists jp without a language name, so authors may use another code. Look the language up by its English name ${LOOKUP}`,
    ],
  ])('says on the first page, rows or none, what %s can miss', (_case, fields, text) => {
    const resolved = [language(fields)];
    expect(noticeOf({ ...FILLED, resolved })).toBe(text);
    expect(noticeOf({ resolved })).toBe(`No models matched. ${text}`);
    expect(noticeOf({ ...FILLED, input: { cursor: 'x' }, resolved })).toBeUndefined();
    expect(noticeOf({ input: { cursor: 'x' }, resolved })).toBe(EMPTY_PAGE_NOTICE);
  });

  it('has nothing to say about a code with a label of its own', () => {
    const resolved = [language({ input: 'yue', value: 'yue', givenCode: 'named' })];
    expect(noticeOf({ ...FILLED, resolved })).toBeUndefined();
    expect(noticeOf({ resolved })).toBe('No models matched.');
  });

  it.each([
    [[], ''],
    [['zh'], ', which has zh'],
  ])('says what the rows of an unlisted language are (similar: %j)', (suggestions, similar) => {
    const resolved = [language({ status: 'unlisted', value: 'zh-CN', suggestions })];
    const start = `"zh-CN" is not in the Hub's language list${similar}`;
    expect(noticeOf({ ...FILLED, resolved })).toBe(
      `${start}, so these rows are only repositories tagged with exactly that text. Look it up ${LOOKUP}`,
    );
    expect(noticeOf({ resolved })).toBe(`No models matched. ${start}. Look it up ${LOOKUP}`);
    expect(noticeOf({ ...FILLED, input: { cursor: 'x' }, resolved })).toBeUndefined();
  });

  it('says beside rows that a language could not be checked, and stays silent on a later page', () => {
    const resolved = [language({ status: 'unchecked', value: 'fa' })];
    expect(noticeOf({ ...FILLED, resolved })).toBe(
      'The Hub\'s language list could not be loaded, so "fa" was sent unchecked.',
    );
    expect(noticeOf({ ...FILLED, input: { cursor: 'x' }, resolved })).toBeUndefined();
  });

  it.each(['task', 'library', 'license', 'modality', 'format'] as const)(
    'has nothing to say about a %s outside its list, or unchecked, beside a language that has',
    (kind) => {
      const listed = language({ value: 'zh', givenCode: 'named', otherCodes: ['zho'] });
      expect(
        noticeOf({
          ...FILLED,
          resolved: [
            filter({ kind, status: 'unlisted' }),
            filter({ kind, status: 'unchecked' }),
            listed,
          ],
        }),
      ).toBe('Language zh is also tagged zho, so search that code too for a complete list.');
    },
  );

  it('puts what a language can miss between the limit and the spelling of an ID', () => {
    expect(
      noticeOf({
        ...FILLED,
        limitNotice: 'limit 5000 is above the 1000-row maximum, so 1000 was applied.',
        input: { trained_on_dataset: 'a/b' },
        resolved: [language({ value: 'zh', givenCode: 'named', otherCodes: ['zho'] })],
      }),
    ).toBe(
      [
        'limit 5000 is above the 1000-row maximum, so 1000 was applied.',
        'Language zh is also tagged zho, so search that code too for a complete list.',
        "Rows cover one spelling of trained_on_dataset. Authors type a dataset's current ID, a former one, or its name without the namespace, so search the other spellings too for a complete list.",
      ].join(' '),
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

  it('names every loaded value for a small vocabulary without pointing to lookup', () => {
    const modalities = [
      '3d',
      'audio',
      'document',
      'geospatial',
      'image',
      'tabular',
      'text',
      'timeseries',
      'video',
    ];
    const resolved = [
      filter({
        kind: 'modality',
        repoType: 'dataset',
        status: 'unlisted',
        value: 'images',
        allValues: modalities,
      }),
    ];
    expect(noticeOf({ noun: 'datasets', resolved })).toBe(
      'No datasets matched. "images" is not in the Hub\'s modality list, which has 3d, audio, document, geospatial, image, tabular, text, timeseries, video.',
    );
    expect(noticeOf({ ...FILLED, noun: 'datasets', resolved })).toBeUndefined();
  });

  it('escapes caller and listed values when naming every value of a small vocabulary', () => {
    const text = '`a` [b](c) | <d>';
    const escaped = '\\`a\\` \\[b\\](c) \\| \\<d>';
    const resolved = [
      filter({
        kind: 'format',
        repoType: 'dataset',
        status: 'unlisted',
        value: text,
        allValues: [text, 'parquet'],
      }),
    ];
    expect(noticeOf({ noun: 'datasets', resolved })).toBe(
      `No datasets matched. "${escaped}" is not in the Hub's format list, which has ${escaped}, parquet.`,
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
      { inference_provider: 'groq' },
      'inference_provider counts only models a provider serves now, so a valid name can match none.',
    ],
    [{ tags: ['MCP-Server'] }, 'tags must match exactly, including case.'],
  ])('explains an input that is easy to get wrong: %j', (input, text) => {
    expect(noticeOf({ input })).toBe(`No models matched. ${text}`);
  });

  it.each([
    [
      { trained_on_dataset: 'a/b' },
      "Rows cover one spelling of trained_on_dataset. Authors type a dataset's current ID, a former one, or its name without the namespace, so search the other spellings too for a complete list.",
    ],
    [
      { uses_model: 'a/b' },
      'Rows cover one spelling of uses_model. A Space can link a repository by its current ID or a former one, so search the other spellings too. The Hub searches only the first 200 linked models of a Space, so one that links more can be missing.',
    ],
    [
      { uses_dataset: 'c/d' },
      'Rows cover one spelling of uses_dataset. A Space can link a repository by its current ID or a former one, so search the other spellings too. The Hub searches only the first 200 linked datasets of a Space, so one that links more can be missing.',
    ],
    [
      { uses_model: 'a/b', uses_dataset: 'c/d' },
      'Rows cover one spelling of uses_model and uses_dataset. A Space can link a repository by its current ID or a former one, so search the other spellings too. The Hub searches only the first 200 linked models and the first 200 linked datasets of a Space, so one that links more can be missing.',
    ],
  ])('says on the first page that rows cover one spelling of an ID: %j', (input, text) => {
    expect(noticeOf({ ...FILLED, input })).toBe(text);
    expect(noticeOf({ ...FILLED, input: { ...input, cursor: 'c' } })).toBeUndefined();
  });

  it.each<[SearchOutcome['input'], NameChecks, string]>([
    [
      { uses_model: 'a/b' },
      { uses_model: { status: 'exact', sent: 'a/b' } },
      'A Space can link a repository by a former ID, so try that spelling too. The Hub searches only the first 200 linked models of a Space, so one that links more can be missing.',
    ],
    [
      { uses_dataset: 'a/b' },
      { uses_dataset: { status: 'missing', sent: 'a/b' } },
      'The Hub has no public dataset "a/b", so check the spelling of uses_dataset, unless the dataset was deleted or made private: links to it still match. The Hub searches only the first 200 linked datasets of a Space, so one that links more can be missing.',
    ],
    [
      { uses_model: 'a/b', uses_dataset: 'c/d', tags: ['t'] },
      {},
      'The Hub searches only the first 200 linked models and the first 200 linked datasets of a Space, so one that links more can be missing. tags must match exactly, including case.',
    ],
  ])('says that links the Hub cut can be why %j matched nothing', (input, names, text) => {
    expect(noticeOf({ noun: 'Spaces', input, names })).toBe(`No Spaces matched. ${text}`);
    const later = noticeOf({ noun: 'Spaces', input: { ...input, cursor: 'c' }, names });
    expect(later).toBe('This page is empty: the previous page was the last.');
  });

  describe('about a name that was looked up', () => {
    const CASE = 'author must match the namespace exactly, including case.';
    const FORMER_LINK = 'A Space can link a repository by a former ID, so try that spelling too.';
    const HAND_TYPED =
      'Authors type dataset IDs by hand, so try a former ID, or the name without its namespace.';
    const other = (sent: string, current: string) => ({ status: 'other', sent, current }) as const;
    const as = (status: 'disabled' | 'exact' | 'missing' | 'unchecked', sent = 'a/b') => ({
      status,
      sent,
    });
    /** The input that comes with a check, as far as the notice reads it. */
    const inputOf = (names: NameChecks) => (names.author ? { author: names.author.sent } : {});

    it.each<[NameChecks, string | undefined]>([
      [
        { author: other('qwen', 'Qwen') },
        "The Hub's current name for this account is Qwen; search again with author set to it.",
      ],
      [
        { author: as('exact', 'THUDM') },
        'author is spelled correctly: the Hub has an account named THUDM.',
      ],
      [
        { author: as('missing', 'qwne') },
        'The Hub has no public user or organization "qwne", so check the spelling of author.',
      ],
      [{ author: as('unchecked', 'qwen') }, CASE],
      [
        { trained_on_dataset: other('squad', 'rajpurkar/squad') },
        "The Hub's current ID for this dataset is rajpurkar/squad; search again with trained_on_dataset set to it.",
      ],
      [{ trained_on_dataset: as('exact') }, HAND_TYPED],
      [
        { trained_on_dataset: as('missing') },
        'The Hub has no public dataset "a/b", so check the spelling of trained_on_dataset, unless the dataset was deleted or made private: links to it still match.',
      ],
      [{ trained_on_dataset: as('disabled') }, HAND_TYPED],
      [{ trained_on_dataset: as('unchecked') }, HAND_TYPED],
      [
        { trained_on_dataset: as('unchecked', 'squad') },
        'Authors type dataset IDs by hand, so try a former ID, or one with a namespace.',
      ],
      [
        { uses_model: other('gpt2', 'openai-community/gpt2') },
        "The Hub's current ID for this model is openai-community/gpt2; search again with uses_model set to it.",
      ],
      [{ uses_model: as('exact') }, FORMER_LINK],
      [
        { uses_model: as('missing') },
        'The Hub has no public model "a/b", so check the spelling of uses_model, unless the model was deleted or made private: links to it still match.',
      ],
      [{ uses_model: as('disabled') }, FORMER_LINK],
      [{ uses_model: as('unchecked') }, FORMER_LINK],
      [
        { uses_dataset: other('A/b', 'a/b') },
        "The Hub's current ID for this dataset is a/b; search again with uses_dataset set to it.",
      ],
      [{ uses_dataset: as('unchecked') }, FORMER_LINK],
      [
        { base_model: as('missing') },
        'The Hub has no public model "a/b", so check the spelling of base_model, unless the model was deleted or made private: links to it still match.',
      ],
      [
        { base_model: as('disabled') },
        'The Hub has no public model "a/b", so check the spelling of base_model, unless the model was deleted or made private: links to it still match.',
      ],
      [
        { base_model: as('unchecked') },
        'The current ID of base_model could not be checked, so "a/b" was sent as written. A former ID, or one in another case, finds only a part of its models or none: search again to check it.',
      ],
      [{ base_model: as('exact') }, undefined],
    ])('has one sentence on an empty page: %j', (names, text) => {
      expect(noticeOf({ input: inputOf(names), names })).toBe(
        ['No models matched.', text].filter(Boolean).join(' '),
      );
    });

    it.each<[string, NameChecks, string[]]>([
      [
        'both links the same way',
        { uses_model: as('exact'), uses_dataset: as('unchecked') },
        [FORMER_LINK],
      ],
      [
        'a wrong one before a right one',
        { uses_model: as('exact'), uses_dataset: as('missing', 'c/d') },
        [
          'The Hub has no public dataset "c/d", so check the spelling of uses_dataset, unless the dataset was deleted or made private: links to it still match.',
          FORMER_LINK,
        ],
      ],
      [
        'two wrong ones, each in its own words',
        { author: other('qwen', 'Qwen'), uses_model: as('missing') },
        [
          "The Hub's current name for this account is Qwen; search again with author set to it.",
          'The Hub has no public model "a/b", so check the spelling of uses_model, unless the model was deleted or made private: links to it still match.',
        ],
      ],
      [
        'an account that is right beside a dataset that could not be checked',
        { author: as('exact', 'a'), trained_on_dataset: as('unchecked') },
        ['author is spelled correctly: the Hub has an account named a.', HAND_TYPED],
      ],
    ])('says for two names %s', (_case, names, sentences) => {
      expect(noticeOf({ input: inputOf(names), names })).toBe(
        ['No models matched.', ...sentences].join(' '),
      );
    });

    it('says of a base model that could not be checked that its rows can be stray, first page only', () => {
      const names = { base_model: as('unchecked', 'gpt2') };
      const resolved = [language({ value: 'zh', givenCode: 'named', otherCodes: ['zho'] })];
      expect(noticeOf({ ...FILLED, names, resolved })).toBe(
        [
          'The current ID of base_model could not be checked, so "gpt2" was sent as written. A former ID, or one in another case, finds only a part of its models or none: search again to check it.',
          'Language zh is also tagged zho, so search that code too for a complete list.',
        ].join(' '),
      );
      expect(noticeOf({ ...FILLED, input: { cursor: 'c' }, names })).toBeUndefined();
    });

    it('says that models can be linked to the former ID of a base model alone, first page only', () => {
      const names = { base_model: other('gpt2', 'openai-community/gpt2') };
      const sentence =
        'base_model was read as openai-community/gpt2, the current ID of gpt2. Models can still be linked to the former ID alone: to list those, search again without base_model and with base_model:gpt2 in tags.';
      expect(noticeOf({ ...FILLED, names })).toBe(sentence);
      expect(noticeOf({ names })).toBe(`No models matched. ${sentence}`);
      expect(noticeOf({ ...FILLED, input: { cursor: 'c' }, names })).toBeUndefined();
      expect(noticeOf({ ...FILLED, names: { base_model: other('Qwen/x', 'qwen/X') } })).toBe(
        undefined,
      );
    });

    it('escapes the names, which the Hub or its users chose', () => {
      const text = '`a` [b](c)';
      const escaped = '\\`a\\` \\[b\\](c)';
      expect(
        noticeOf({
          input: { author: text },
          names: { author: other(text, text), uses_model: as('missing', text) },
        }),
      ).toBe(
        [
          'No models matched.',
          `The Hub's current name for this account is ${escaped}; search again with author set to it.`,
          `The Hub has no public model "${escaped}", so check the spelling of uses_model, unless the model was deleted or made private: links to it still match.`,
        ].join(' '),
      );
      expect(
        noticeOf({
          input: { author: text },
          names: { author: { status: 'exact', sent: text, counts: { model: 0 } } },
        }),
      ).toBe(
        `No models matched. The Hub has an account named ${escaped}, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.`,
      );
      expect(
        noticeOf({
          noun: 'Spaces',
          input: { author: text },
          names: { author: { status: 'other', sent: text, current: text, counts: { space: 0 } } },
        }),
      ).toBe(
        `No Spaces matched. The Hub's current name for this account is ${escaped}, and it has no public Spaces. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.`,
      );
    });

    it.each<[SearchOutcome['noun'], { model?: number; dataset?: number; space?: number }]>([
      ['models', { model: 0, dataset: 1, space: 1 }],
      ['datasets', { model: 1, dataset: 0, space: 1 }],
      ['Spaces', { model: 1, dataset: 1, space: 0 }],
    ])('says when an account has no public %s for exact and re-cased names', (noun, counts) => {
      expect(
        noticeOf({
          noun,
          input: { author: 'THUDM' },
          names: { author: { status: 'exact', sent: 'THUDM', counts } },
        }),
      ).toBe(
        `No ${noun} matched. The Hub has an account named THUDM, and it has no public ${noun}. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.`,
      );
      expect(
        noticeOf({
          noun,
          input: { author: 'thudm' },
          names: { author: { status: 'other', sent: 'thudm', current: 'THUDM', counts } },
        }),
      ).toBe(
        `No ${noun} matched. The Hub's current name for this account is THUDM, and it has no public ${noun}. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.`,
      );
    });

    it.each<[SearchOutcome['noun'], { model?: number; dataset?: number; space?: number }]>([
      ['models', { model: 5, dataset: 0, space: 0 }],
      ['datasets', { model: 0, dataset: 2, space: 0 }],
      ['Spaces', { model: 0, dataset: 0, space: 1 }],
      ['datasets', { model: 0 }],
    ])(
      'keeps the existing account sentences when %s count is positive or absent (%j)',
      (noun, counts) => {
        expect(
          noticeOf({
            noun,
            input: { author: 'THUDM' },
            names: { author: { status: 'exact', sent: 'THUDM', counts } },
          }),
        ).toBe(
          `No ${noun} matched. author is spelled correctly: the Hub has an account named THUDM.`,
        );
        expect(
          noticeOf({
            noun,
            input: { author: 'thudm' },
            names: { author: { status: 'other', sent: 'thudm', current: 'THUDM', counts } },
          }),
        ).toBe(
          `No ${noun} matched. The Hub's current name for this account is THUDM; search again with author set to it.`,
        );
      },
    );

    it('keeps notice ordering when an exact author has no public repositories alongside other filters', () => {
      expect(
        noticeOf({
          input: { author: 'THUDM', query: 'glm' },
          appliedFilters: ['query=glm', 'author=THUDM'],
          names: { author: { status: 'exact', sent: 'THUDM', counts: { model: 0 } } },
          resolved: [filter({ status: 'unlisted', kind: 'task', value: 'nap' })],
        }),
      ).toBe(
        [
          'No models matched.',
          '"nap" is not in the Hub\'s task list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: task).',
          'The Hub has an account named THUDM, and it has no public models. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.',
          'query matches words in repository IDs, not card text; try fewer words.',
          'Filters combine with AND; drop one and search again.',
        ].join(' '),
      );
    });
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
          inference_provider: 'groq',
          tags: ['t'],
          trained_on_dataset: 'c/d',
        },
        names: {
          base_model: { status: 'missing', sent: 'e/f' },
          trained_on_dataset: { status: 'exact', sent: 'c/d' },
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
        'The Hub has no public model "e/f", so check the spelling of base_model, unless the model was deleted or made private: links to it still match.',
        '"t" is not in the Hub\'s task list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: task).',
        '"u" is not in the Hub\'s library list. Look it up with hfhub_lookup_vocabulary (repo_type: model, kind: library).',
        'The Hub\'s license list could not be loaded, so "l" was sent unchecked.',
        'author must match the namespace exactly, including case.',
        'query matches words in repository IDs, not card text; try fewer words.',
        'Authors type dataset IDs by hand, so try a former ID, or the name without its namespace.',
        'inference_provider counts only models a provider serves now, so a valid name can match none.',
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
    expect(
      noticeOf({
        ...FILLED,
        resolved: [
          language({ value: text, givenCode: 'named', otherCodes: [text] }),
          language({ value: text, givenCode: 'nameless' }),
          language({ status: 'unlisted', value: text, suggestions: [text] }),
          language({ status: 'unchecked', value: text }),
        ],
      }),
    ).toBe(
      [
        `Language ${escaped} is also tagged ${escaped}, so search that code too for a complete list.`,
        `The Hub lists ${escaped} without a language name, so authors may use another code. Look the language up by its English name ${LOOKUP}`,
        `"${escaped}" is not in the Hub's language list, which has ${escaped}, so these rows are only repositories tagged with exactly that text. Look it up ${LOOKUP}`,
        `The Hub's language list could not be loaded, so "${escaped}" was sent unchecked.`,
      ].join(' '),
    );
  });
});
