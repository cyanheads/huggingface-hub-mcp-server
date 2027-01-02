/**
 * @fileoverview Tests for the Hub's published tag lists: which request reads each one, how a caller's filter value is matched step by step, and what happens when a list is old, shared by several callers, or cannot be read. Expected values come from docs/design.md: "Filter values the Hub does not know", `hfhub_lookup_vocabulary`, and "Vocabulary refresh".
 * @module tests/services/huggingface-hub/vocabulary.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HubHttp } from '@/services/huggingface-hub/http.js';
import type { VocabularyKind, VocabularyRepoType } from '@/services/huggingface-hub/types.js';
import { VocabularyStore } from '@/services/huggingface-hub/vocabulary.js';
import vocabularyDatasets from '../../fixtures/huggingface-hub/vocabulary-datasets.json' with {
  type: 'json',
};
import vocabularyModels from '../../fixtures/huggingface-hub/vocabulary-models.json' with {
  type: 'json',
};
import { FAKE_TOKEN, hang, type Reply, scriptHub, unreachable } from '../../helpers/hub-fetch.js';

const hub = scriptHub();

const PATHS = {
  model: '/api/models-tags-by-type',
  dataset: '/api/datasets-tags-by-type',
} as const;

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** The Hub's name for each list, from the design's table. */
const LISTS: [VocabularyRepoType, VocabularyKind, string][] = [
  ['model', 'task', 'pipeline_tag'],
  ['model', 'library', 'library'],
  ['model', 'license', 'license'],
  ['model', 'language', 'language'],
  ['model', 'other', 'other'],
  ['dataset', 'task', 'task_categories'],
  ['dataset', 'subtask', 'task_ids'],
  ['dataset', 'library', 'library'],
  ['dataset', 'license', 'license'],
  ['dataset', 'language', 'language'],
  ['dataset', 'modality', 'modality'],
  ['dataset', 'format', 'format'],
  ['dataset', 'size_category', 'size_categories'],
  ['dataset', 'other', 'other'],
];

/** What the Hub answers for one list, taken from its recorded lists. */
function recordedList(repoType: VocabularyRepoType, kind: VocabularyKind): Response {
  const name = LISTS.find(([type, listKind]) => type === repoType && listKind === kind)?.[2] ?? '';
  const lists: Record<string, unknown> =
    repoType === 'model' ? vocabularyModels : vocabularyDatasets;
  return Response.json({ [name]: lists[name] });
}

/** A made-up list, each entry as its ID and label. */
const list = (name: string, ...entries: [id: string, label: string][]): Response =>
  Response.json({ [name]: entries.map(([id, label]) => ({ id, label, type: name })) });

const store = () => new VocabularyStore(new HubHttp({ token: undefined, version: '1.2.3' }));

const never = new AbortController().signal;

/** Matches one value against a list that a fresh store loads. */
async function resolve(
  repoType: VocabularyRepoType,
  kind: VocabularyKind,
  text: string,
  reply: Reply = recordedList(repoType, kind),
) {
  hub.on(PATHS[repoType], reply);
  return await store().resolve(repoType, kind, text, never);
}

/** What a promise was rejected with. Handled at once, so a later step of the clock does not find it unhandled. */
const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error('Expected a failure.');
    },
    (error: unknown) => error,
  );

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('reading a list', () => {
  it.each(LISTS)('asks for the %s list of kind %s as type=%s', async (repoType, kind, name) => {
    hub.on(PATHS[repoType], recordedList(repoType, kind));
    const { entries } = await store().get(repoType, kind, never);
    expect(hub.requests.map(({ url }) => url)).toEqual([
      `https://huggingface.co/api/${repoType}s-tags-by-type?type=${name}`,
    ]);
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each<[string, VocabularyRepoType, VocabularyKind, object]>([
    [
      'a bare tag with its task family',
      'model',
      'task',
      {
        value: 'text-classification',
        label: 'Text Classification',
        tag: 'text-classification',
        group: 'nlp',
      },
    ],
    [
      'a prefixed tag, whose value has no prefix',
      'dataset',
      'language',
      { value: 'en', label: 'English', tag: 'language:en' },
    ],
    [
      'a prefix that differs from the name of the kind',
      'dataset',
      'size_category',
      { value: 'n<1K', label: '< 1K', tag: 'size_categories:n<1K' },
    ],
    [
      'a subtask, which goes into tags whole',
      'dataset',
      'subtask',
      {
        value: 'task_ids:language-modeling',
        label: 'language-modeling',
        tag: 'task_ids:language-modeling',
      },
    ],
    [
      'a dataset library, which goes into tags whole',
      'dataset',
      'library',
      { value: 'library:datasets', label: 'Datasets', tag: 'library:datasets' },
    ],
    [
      'a tag of no other kind',
      'model',
      'other',
      { value: 'moe', label: 'Mixture of Experts', tag: 'moe' },
    ],
  ])(
    'gives the value to pass and the tag as records show it: %s',
    async (_case, repoType, kind, first) => {
      hub.on(PATHS[repoType], recordedList(repoType, kind));
      const { entries } = await store().get(repoType, kind, never);
      expect(entries[0]).toEqual(first);
    },
  );

  it('keeps every entry, in Hub order', async () => {
    hub.on(PATHS.dataset, recordedList('dataset', 'language'));
    const { entries } = await store().get('dataset', 'language', never);
    expect(entries.map(({ value }) => value)).toEqual(['en', 'fra', 'fr', 'ja', 'eng', 'jpn']);
  });

  it('reads an empty list as empty', async () => {
    hub.on(PATHS.model, list('license'));
    expect((await store().get('model', 'license', never)).entries).toEqual([]);
  });

  it('never sends HF_TOKEN, nor checks it', async () => {
    hub.on(PATHS.model, recordedList('model', 'license'));
    const withToken = new VocabularyStore(new HubHttp({ token: FAKE_TOKEN, version: '1.2.3' }));
    await withToken.get('model', 'license', never);
    expect(hub.requests.map(({ authorization, path }) => [path, authorization])).toEqual([
      [PATHS.model, undefined],
    ]);
  });

  it('sends nothing for a kind that models do not have', async () => {
    await expect(store().get('model', 'modality', never)).rejects.toThrow(McpError);
    expect(hub.requests).toEqual([]);
  });
});

describe('matching a filter value', () => {
  it('reports what was written beside what to send', async () => {
    expect(await resolve('model', 'license', '  Apache 2.0 ')).toEqual({
      input: 'Apache 2.0',
      kind: 'license',
      otherCodes: [],
      repoType: 'model',
      status: 'listed',
      suggestions: [],
      value: 'apache-2.0',
    });
  });

  describe('step 1: spaces around the value and its own prefix are dropped', () => {
    it.each<[VocabularyRepoType, VocabularyKind, string, string]>([
      ['model', 'license', ' mit ', 'mit'],
      ['model', 'license', 'license:mit', 'mit'],
      ['model', 'license', 'License: MIT', 'mit'],
      ['model', 'language', 'language:ja', 'ja'],
      ['dataset', 'task', 'task_categories:token-classification', 'token-classification'],
      ['dataset', 'language', 'language:fra', 'fra'],
      ['dataset', 'modality', 'modality:text', 'text'],
      ['dataset', 'format', 'format:parquet', 'parquet'],
      ['dataset', 'size_category', 'size_categories:100K<n<1M', '100K<n<1M'],
    ])('%s %s: %j is %j', async (repoType, kind, text, value) => {
      expect(await resolve(repoType, kind, text)).toMatchObject({ status: 'listed', value });
    });

    it.each<[VocabularyKind, string, string]>([
      ['subtask', 'task_ids:language-modeling', 'task_ids:language-modeling'],
      ['subtask', 'language-modeling', 'task_ids:language-modeling'],
      ['library', 'library:mlcroissant', 'library:mlcroissant'],
      ['library', 'datasets', 'library:datasets'],
      ['other', 'medical', 'medical'],
    ])('but %s values stay whole tags: %j is %j', async (kind, text, value) => {
      expect(await resolve('dataset', kind, text)).toMatchObject({ status: 'listed', value });
    });

    it('and the prefix of another kind stays', async () => {
      expect(await resolve('model', 'license', 'library:mit')).toMatchObject({
        status: 'unlisted',
        value: 'library:mit',
      });
    });
  });

  describe('step 2: an exact value, then an exact label', () => {
    it.each<[VocabularyRepoType, VocabularyKind, string, string]>([
      ['model', 'license', 'llama3.1', 'llama3.1'],
      ['model', 'library', 'PyTorch', 'pytorch'],
      ['model', 'other', 'Mixture of Experts', 'moe'],
      ['dataset', 'modality', 'Time-series', 'timeseries'],
      ['dataset', 'size_category', '100K - 1M', '100K<n<1M'],
    ])('%s %s: %j is %j', async (repoType, kind, text, value) => {
      expect(await resolve(repoType, kind, text)).toMatchObject({ status: 'listed', value });
    });

    it('takes a value over a label that reads the same', async () => {
      const reply = list('library', ['one', 'two'], ['two', 'three']);
      expect(await resolve('model', 'library', 'two', reply)).toMatchObject({ value: 'two' });
    });

    it('takes a label over a value it only folds to, so Lao is lo and not lao', async () => {
      const reply = list('language', ['lao', 'Lao'], ['lo', 'Lao']);
      expect(await resolve('model', 'language', 'Lao', reply)).toMatchObject({
        otherCodes: ['lao'],
        status: 'listed',
        value: 'lo',
      });
      const licenses = list('license', ['license:open-use', 'x'], ['license:ou-1', 'Open Use']);
      expect(await resolve('model', 'license', 'Open Use', licenses)).toMatchObject({
        value: 'ou-1',
      });
    });
  });

  describe('step 3: the same, ignoring case and the choice of space, underscore, or hyphen', () => {
    it.each<[VocabularyRepoType, VocabularyKind, string, string]>([
      ['model', 'license', 'Apache 2.0', 'apache-2.0'],
      ['model', 'license', 'CC_BY_4.0', 'cc-by-4.0'],
      ['model', 'task', 'automatic_speech_recognition', 'automatic-speech-recognition'],
      ['model', 'task', 'Automatic  Speech - Recognition', 'automatic-speech-recognition'],
      ['model', 'task', 'fill mask', 'fill-mask'],
      ['model', 'library', 'Sentence Transformers', 'sentence-transformers'],
      ['model', 'other', 'mixture-of-experts', 'moe'],
      ['dataset', 'format', 'TRACES', 'agent-traces'],
    ])('%s %s: %j is %j', async (repoType, kind, text, value) => {
      expect(await resolve(repoType, kind, text)).toMatchObject({ status: 'listed', value });
    });

    it('takes a folded value over a folded label', async () => {
      const reply = list('library', ['x', 'Some Tool'], ['some_tool', 'y']);
      expect(await resolve('model', 'library', 'SOME-TOOL', reply)).toMatchObject({
        value: 'some_tool',
      });
    });

    it('takes the first in Hub order when several entries fold alike', async () => {
      const reply = list('license', ['license:Open_Use', 'a'], ['license:open-use', 'b']);
      expect(await resolve('model', 'license', 'open use', reply)).toMatchObject({
        value: 'Open_Use',
      });
      expect(await resolve('model', 'license', 'APACHE-2.0')).toMatchObject({
        value: 'apache-2.0',
      });
    });
  });

  describe('step 4: a language label that several codes share', () => {
    it.each<[VocabularyRepoType, string, string, string[]]>([
      ['model', 'English', 'en', ['eng']],
      ['model', 'english', 'en', ['eng']],
      ['dataset', 'French', 'fr', ['fra']],
      ['dataset', 'FRENCH', 'fr', ['fra']],
    ])('%s: %j is %j, and %j are named', async (repoType, text, value, otherCodes) => {
      expect(await resolve(repoType, 'language', text)).toMatchObject({
        otherCodes,
        status: 'listed',
        value,
      });
    });

    it('names every other code, in Hub order', async () => {
      const reply = list('language', ['zho', 'Chinese'], ['zh', 'Chinese'], ['chi', 'Chinese']);
      expect(await resolve('model', 'language', 'Chinese', reply)).toMatchObject({
        otherCodes: ['zho', 'chi'],
        value: 'zh',
      });
    });

    it('names none for a label only one code has', async () => {
      expect(await resolve('model', 'language', 'Norwegian')).toMatchObject({
        otherCodes: [],
        value: 'no',
      });
    });

    /** Names of different languages, or of two codes of one, that only an accent tells apart, in an order that puts the wrong one first. */
    const accented = () =>
      list(
        'language',
        ['guq', 'Aché'],
        ['yif', 'Ache'],
        ['vro', 'Võro'],
        ['vor', 'Voro'],
        ['bfa', 'Bari'],
        ['mot', 'Barí'],
        ['tay', 'Atayal'],
        ['tyz', 'Tày'],
        ['mi', 'Māori'],
        ['mri', 'Maori'],
      );

    it.each([
      ['ache', 'yif'],
      ['aché', 'guq'],
      ['voro', 'vor'],
      ['VÕRO', 'vro'],
      ['barí', 'mot'],
      ['bari', 'bfa'],
      ['tày', 'tyz'],
      ['maori', 'mri'],
      ['Māori', 'mi'],
    ])('tells names apart by their accents: %j is %s', async (text, value) => {
      expect(await resolve('model', 'language', text, accented())).toMatchObject({
        otherCodes: [],
        status: 'listed',
        value,
      });
    });

    it('names none for a kind other than language', async () => {
      const reply = list('library', ['tool-a', 'Tool'], ['tb', 'Tool']);
      expect(await resolve('model', 'library', 'Tool', reply)).toMatchObject({
        otherCodes: [],
        value: 'tool-a',
      });
    });
  });

  describe('step 5: the word "license" is dropped from a license', () => {
    it.each<[VocabularyRepoType, string, string]>([
      ['model', 'MIT License', 'mit'],
      ['model', 'Apache License 2.0', 'apache-2.0'],
      ['dataset', 'license:mit license', 'mit'],
    ])('%s license: %j is %j', async (repoType, text, value) => {
      expect(await resolve(repoType, 'license', text)).toMatchObject({ status: 'listed', value });
    });

    it('keeps the word in a listed value that has it, and in every other list', async () => {
      const licenses = list('license', ['license:if', 'if'], ['license:if-license', 'if-license']);
      expect(await resolve('model', 'license', 'IF License', licenses)).toMatchObject({
        status: 'listed',
        value: 'if-license',
      });
      expect(await resolve('model', 'library', 'gguf license')).toMatchObject({
        status: 'unlisted',
        value: 'gguf license',
      });
    });
  });

  describe('step 6: all of these again, with plain dashes and without quotes around the value', () => {
    it.each([200, 404])(
      'rejects a prefix without a value when the list answers %i',
      async (status) => {
        const reply = status === 200 ? list('library') : new Response('', { status });
        await expect(resolve('model', 'library', '“library:”', reply)).rejects.toMatchObject({
          data: { reason: 'invalid_filter' },
        });
      },
    );

    it('takes a published match before the empty plain fallback', async () => {
      const reply = list('library', ['a', '“library:”']);
      expect(await resolve('model', 'library', '“library:”', reply)).toMatchObject({
        value: 'a',
        status: 'listed',
      });
    });

    it('keeps a punctuation tag even when the list cannot be read', async () => {
      expect(
        await resolve('model', 'library', 'library:-', new Response('', { status: 404 })),
      ).toMatchObject({
        status: 'unchecked',
        value: '-',
      });
    });

    it.each<[VocabularyRepoType, VocabularyKind, string, string]>([
      ['model', 'license', 'apache\u20112.0', 'apache-2.0'],
      ['model', 'license', 'Apache\u20132.0', 'apache-2.0'],
      ['model', 'license', '\u201cMIT License\u201d', 'mit'],
      ['model', 'license', '"mit"', 'mit'],
      ['model', 'license', '\u201clicense:apache\u20112.0\u201d', 'apache-2.0'],
      ['model', 'license', 'license: \u201cmit\u201d', 'mit'],
      ['model', 'task', 'text\u2013to\u2013speech', 'text-to-speech'],
      ['model', 'library', '\u00abSentence\u2011Transformers\u00bb', 'sentence-transformers'],
      ['model', 'language', "'ja'", 'ja'],
      ['model', 'language', '\u201cjapanese\u201d', 'ja'],
      ['dataset', 'modality', 'Time\u2011series', 'timeseries'],
      ['dataset', 'format', '"agent\u2011traces"', 'agent-traces'],
    ])('%s %s: %j is %j', async (repoType, kind, text, value) => {
      expect(await resolve(repoType, kind, text)).toMatchObject({
        input: text,
        status: 'listed',
        suggestions: [],
        value,
      });
    });

    it('comes after the value as written, which a list can hold', async () => {
      const reply = list('library', ['a-b', 'X'], ['a\u2013b', 'Y'], ['c', 'D'], ['e', '"D"']);
      expect(await resolve('model', 'library', 'a\u2013b', reply)).toMatchObject({
        value: 'a\u2013b',
      });
      hub.on(PATHS.model, list('library', ['c', 'D'], ['e', '"D"']));
      expect(await store().resolve('model', 'library', '"D"', never)).toMatchObject({ value: 'e' });
    });
  });

  describe('step 7: a language name without its accents, and with any apostrophe', () => {
    it.each([
      ['Norwegian Bokmal', 'nb'],
      ['\u201cnorwegian\u2013bokmal\u201d', 'nb'],
      ['Norwegian Bokma\u030al', 'nb'],
      ['Norw\u00e9gian', 'no'],
    ])('%j is %s', async (text, value) => {
      expect(await resolve('model', 'language', text)).toMatchObject({ status: 'listed', value });
    });

    it.each([
      ['K\u2019iche\u2019', 'quc'],
      ["K'iche'", 'quc'],
      ["gwich'in", 'gwi'],
      ["N'Ko", 'nqo'],
      ['\u201cN\u02bcKo\u201d', 'nqo'],
    ])('%j is %s, whichever apostrophe the Hub writes', async (text, value) => {
      const reply = list(
        'language',
        ['quc', "K'iche'"],
        ['gwi', 'Gwich\u02bcin'],
        ['nqo', 'N\u2019Ko'],
      );
      expect(await resolve('model', 'language', text, reply)).toMatchObject({
        status: 'listed',
        value,
      });
    });

    it('names the other codes of the label', async () => {
      const reply = list(
        'language',
        ['nob', 'Norwegian Bokm\u00e5l'],
        ['nb', 'Norwegian Bokm\u00e5l'],
      );
      expect(await resolve('model', 'language', 'Norwegian Bokmal', reply)).toMatchObject({
        otherCodes: ['nob'],
        value: 'nb',
      });
    });

    it('leaves a name open that fits two languages, and suggests both before any other', async () => {
      const reply = list(
        'language',
        ['bch', 'Bariai'],
        ['gby', 'Gbari'],
        ['bfa', 'Bari'],
        ['mot', 'Bar\u00ed'],
      );
      expect(await resolve('model', 'language', 'B\u00e0ri', reply)).toMatchObject({
        otherCodes: [],
        status: 'unlisted',
        suggestions: ['bfa', 'mot', 'bch'],
        value: 'B\u00e0ri',
      });
    });

    it('is for languages alone', async () => {
      const reply = list('library', ['x', 'Caf\u00e9']);
      expect(await resolve('model', 'library', 'cafe', reply)).toMatchObject({
        status: 'unlisted',
        value: 'cafe',
      });
    });
  });

  describe('step 8: anything else is sent in that plain form', () => {
    it.each<[VocabularyRepoType, VocabularyKind, string, string]>([
      ['model', 'license', '\u201cmy\u2011licence\u201d', 'my-licence'],
      ['dataset', 'task', '\u2018image\u2013matching\u2019', 'image-matching'],
      ['model', 'library', 'the "best" library', 'the "best" library'],
      ['model', 'language', 'Fran\u00e7ais', 'Fran\u00e7ais'],
      ['model', 'license', '\u2013', '\u2013'],
      ['model', 'license', '\u201c\u201d', '\u201c\u201d'],
    ])('%s %s: %j is sent as %j', async (repoType, kind, text, value) => {
      expect(await resolve(repoType, kind, text)).toMatchObject({
        input: text,
        status: 'unlisted',
        suggestions: [],
        value,
      });
    });

    it.each<[VocabularyRepoType, VocabularyKind, string]>([
      ['model', 'library', 'Model Optimizer'],
      ['model', 'license', 'CC-BY-4.0-Modified'],
      ['dataset', 'license', 'unknown'],
      ['model', 'task', 'constructor'],
      ['model', 'task', '__proto__'],
    ])('%s %s: %j', async (repoType, kind, text) => {
      expect(await resolve(repoType, kind, text)).toEqual({
        input: text,
        kind,
        otherCodes: [],
        repoType,
        status: 'unlisted',
        suggestions: [],
        value: text,
      });
    });

    it.each<[string, VocabularyRepoType, VocabularyKind, string, string[]]>([
      [
        'the first three that hold the word',
        'model',
        'task',
        'text',
        ['text-classification', 'text-generation', 'text-to-speech'],
      ],
      ['every word, with others between them', 'model', 'task', 'Text Speech', ['text-to-speech']],
      ['none when the words come in another order', 'model', 'task', 'speech to text', []],
      ['a word of the label alone', 'model', 'other', 'experts', ['moe']],
      ['a letter outside ASCII in the label', 'model', 'language', 'BOKMÅL', ['nb']],
      ['none when one word is missing', 'model', 'task', 'text editing', []],
      ['none for punctuation alone', 'model', 'task', '-', []],
      ['none for quotes alone', 'model', 'task', '\u201c\u201d', []],
      ['a word without its accent', 'model', 'language', 'Bokmal', ['nb']],
      ['a word in quotes', 'model', 'library', '"sentence" former', ['sentence-transformers']],
    ])('suggests %s', async (_case, repoType, kind, text, suggestions) => {
      expect(await resolve(repoType, kind, text)).toMatchObject({
        status: 'unlisted',
        suggestions,
        value: text,
      });
    });

    it.each([
      ['zh-CN', ['zh']],
      ['zh_Hant_TW', ['zh']],
      ['ZH\u2011cn', ['zh']],
      ['\u201cde-AT\u201d', ['de']],
      ['deu-AT', ['deu']],
      ['pt-BR', []],
      ['zh CN', []],
      ['zhCN', []],
    ])('suggests the code a regional form starts with: %j has %j', async (text, suggestions) => {
      expect(await resolve('model', 'language', text)).toMatchObject({
        status: 'unlisted',
        suggestions,
      });
    });

    it('suggests that code first, once, and three values at most', async () => {
      const reply = list(
        'language',
        ['a', 'Old Persian One'],
        ['b', 'Old Persian Two'],
        ['c', 'Old Persian Three'],
        ['old', 'Old Persian Four'],
      );
      expect(await resolve('model', 'language', 'old-persian', reply)).toMatchObject({
        suggestions: ['old', 'a', 'b'],
      });
    });

    it('suggests no such code outside languages', async () => {
      const reply = list('license', ['license:gpl', 'gpl']);
      expect(await resolve('model', 'license', 'gpl-9', reply)).toMatchObject({
        status: 'unlisted',
        suggestions: [],
      });
    });

    it('carries every loaded modality value in Hub order for unlisted inputs', async () => {
      const modalities = [
        ['modality:3d', '3D'],
        ['modality:audio', 'Audio'],
        ['modality:document', 'Document'],
        ['modality:geospatial', 'Geospatial'],
        ['modality:image', 'Image'],
        ['modality:tabular', 'Tabular'],
        ['modality:text', 'Text'],
        ['modality:timeseries', 'Time-series'],
        ['modality:video', 'Video'],
      ] as [string, string][];
      const expected = [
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
      const vocabularies = store();
      hub.on(PATHS.dataset, list('modality', ...modalities));
      for (const value of ['images', 'pdf', 'multimodal', 'speech', 'time']) {
        expect(await vocabularies.resolve('dataset', 'modality', value, never)).toEqual({
          input: value,
          kind: 'modality',
          otherCodes: [],
          repoType: 'dataset',
          status: 'unlisted',
          suggestions: [],
          allValues: expected,
          value,
        });
      }
      expect(await vocabularies.resolve('dataset', 'modality', 'Image', never)).toEqual({
        input: 'Image',
        kind: 'modality',
        otherCodes: [],
        repoType: 'dataset',
        status: 'listed',
        suggestions: [],
        value: 'image',
      });
      expect(await vocabularies.resolve('dataset', 'modality', 'time series', never)).toMatchObject(
        { status: 'listed', value: 'timeseries' },
      );
      expect(hub.requests).toHaveLength(1);
    });

    it('carries every loaded format value in Hub order for unlisted inputs', async () => {
      const formats = [
        ['format:json', 'json'],
        ['format:csv', 'csv'],
        ['format:parquet', 'parquet'],
        ['format:optimized-parquet', 'optimized-parquet'],
        ['format:agent-traces', 'Traces'],
        ['format:imagefolder', 'imagefolder'],
        ['format:audiofolder', 'soundfolder'],
        ['format:webdataset', 'webdataset'],
        ['format:text', 'text'],
        ['format:arrow', 'arrow'],
      ] as [string, string][];
      const expected = [
        'json',
        'csv',
        'parquet',
        'optimized-parquet',
        'agent-traces',
        'imagefolder',
        'audiofolder',
        'webdataset',
        'text',
        'arrow',
      ];
      const vocabularies = store();
      hub.on(PATHS.dataset, list('format', ...formats));
      for (const [raw, plain] of [
        ['JSONL', 'JSONL'],
        ['.parquet', '.parquet'],
        ['tsv', 'tsv'],
        ['parq', 'parq'],
        ['\u201c.parquet\u201d', '.parquet'],
        ['format:xlsx', 'xlsx'],
      ] as const) {
        expect(await vocabularies.resolve('dataset', 'format', raw, never)).toEqual({
          input: raw,
          kind: 'format',
          otherCodes: [],
          repoType: 'dataset',
          status: 'unlisted',
          suggestions: [],
          allValues: expected,
          value: plain,
        });
      }
      expect(await vocabularies.resolve('dataset', 'format', 'Parquet', never)).toMatchObject({
        status: 'listed',
        value: 'parquet',
      });
      expect(hub.requests).toHaveLength(1);
    });

    it('falls back to suggestions when modality or format is empty or exceeds 25 entries', async () => {
      const makeFormats = (count: number) =>
        list(
          'format',
          ...Array.from({ length: count }, (_, index): [string, string] => [
            `format:fmt-${index}`,
            `fmt-${index}`,
          ]),
        );
      const empty = await resolve('dataset', 'modality', 'images', list('modality'));
      expect(empty).not.toHaveProperty('allValues');
      expect(empty.suggestions).toEqual([]);

      const single = await resolve(
        'dataset',
        'modality',
        'images',
        list('modality', ['modality:text', 'Text']),
      );
      expect(single.allValues).toEqual(['text']);

      const atCap = await resolve('dataset', 'format', 'fmt', makeFormats(25));
      expect(atCap.allValues).toHaveLength(25);
      expect(atCap.suggestions).toEqual([]);

      const overCap = await resolve('dataset', 'format', 'fmt', makeFormats(26));
      expect(overCap).not.toHaveProperty('allValues');
      expect(overCap.suggestions).toEqual(['fmt-0', 'fmt-1', 'fmt-2']);
    });

    it.each<[VocabularyRepoType, VocabularyKind]>([
      ['dataset', 'task'],
      ['dataset', 'license'],
      ['dataset', 'language'],
      ['model', 'task'],
      ['model', 'library'],
      ['model', 'license'],
      ['model', 'language'],
    ])('never sets allValues for %s %s even on small fixtures', async (repoType, kind) => {
      const resolved = await resolve(repoType, kind, 'zzznomatch');
      expect(resolved.status).toBe('unlisted');
      expect(resolved).not.toHaveProperty('allValues');
    });
  });

  describe('a language given as a listed code', () => {
    const codes = () =>
      list(
        'language',
        ['zho', 'Chinese'],
        ['zh', 'Chinese'],
        ['cmn', 'Mandarin Chinese'],
        ['jp', 'jp'],
        ['ger', 'ger'],
        ['lao', 'Lao'],
        ['lo', 'Lao'],
        ['aaa', 'Xyz'],
        ['aab', 'Xyz'],
        ['xy', 'Xyz'],
        ['code', 'code'],
        ['scandinavia', 'scandinavia'],
      );

    it.each<[string, string, string[], 'named' | 'nameless']>([
      ['zh', 'zh', ['zho'], 'named'],
      ['zho', 'zho', ['zh'], 'named'],
      ['ZHO', 'zho', ['zh'], 'named'],
      ['language:zho', 'zho', ['zh'], 'named'],
      ['\u201czho\u201d', 'zho', ['zh'], 'named'],
      ['lao', 'lao', ['lo'], 'named'],
      ['aab', 'aab', ['aaa', 'xy'], 'named'],
      ['cmn', 'cmn', [], 'named'],
      ['jp', 'jp', [], 'nameless'],
      ['JP', 'jp', [], 'nameless'],
      ['ger', 'ger', [], 'nameless'],
      // Words that are their own names, though they stand among the codes.
      ['code', 'code', [], 'named'],
      ['scandinavia', 'scandinavia', [], 'named'],
    ])('%j is %s, beside %j, and is %s', async (text, value, otherCodes, givenCode) => {
      expect(await resolve('model', 'language', text, codes())).toMatchObject({
        givenCode,
        otherCodes,
        status: 'listed',
        value,
      });
    });

    it.each(['Chinese', 'chinese', 'Lao', 'Mandarin\u2011Chinese'])(
      'is not what a name is: %j',
      async (text) => {
        const resolved = await resolve('model', 'language', text, codes());
        expect(resolved.status).toBe('listed');
        expect(resolved.givenCode).toBeUndefined();
      },
    );

    it('is said of no other kind', async () => {
      const reply = list('library', ['mlx', 'mlx'], ['a', 'Same'], ['b', 'Same']);
      const resolved = await resolve('model', 'library', 'mlx', reply);
      expect(resolved).toMatchObject({ otherCodes: [], status: 'listed', value: 'mlx' });
      expect(resolved.givenCode).toBeUndefined();
    });
  });

  describe('a very long value', () => {
    /** As many languages as the longest list the Hub publishes. Each label holds the letter a three times. */
    const languages = () =>
      list(
        'language',
        ...Array.from({ length: 8_340 }, (_, i): [string, string] => [`l${i}`, `Banana ${i}`]),
      );

    it('of many short words is looked for in a whole list', async () => {
      const text = `${'a '.repeat(30_000)}zulu`;
      expect(await resolve('model', 'language', text, languages())).toMatchObject({
        status: 'unlisted',
        suggestions: [],
        value: text,
      });
    });

    it.each([
      ['spaces', ' '],
      ['spaces, hyphens, and underscores in turn', ' -_'],
    ])('is folded where it holds a run of %s', async (_case, run) => {
      const text = `Apache${run.repeat(200_000)}2.0`;
      expect(await resolve('model', 'license', text)).toMatchObject({
        status: 'listed',
        value: 'apache-2.0',
      });
      expect(await resolve('model', 'task', `text${run.repeat(200_000)}speech`)).toMatchObject({
        status: 'unlisted',
        suggestions: ['text-to-speech'],
      });
    });
  });
});

describe('a list that cannot be loaded', () => {
  const failures: [string, Reply[]][] = [
    ['two 503s', [new Response('', { status: 503 }), new Response('', { status: 503 })]],
    ['no connection', [unreachable, unreachable]],
    ['a page that is not JSON', [new Response('<html>'), new Response('<html>')]],
    ['a list in another shape', [Response.json({ license: [{ id: 7 }] })]],
    ['an answer without the list', [Response.json({})]],
    ['a 401', [new Response('', { status: 401 })]],
    ['a 400', [new Response('', { status: 400 })]],
    ['no answer', [hang]],
  ];

  it.each(failures)('fails a lookup as vocabulary_unavailable after %s', async (_case, replies) => {
    hub.on(PATHS.model, ...replies);
    const rejection = rejectionOf(store().get('model', 'license', never));
    await vi.advanceTimersByTimeAsync(15 * SECOND_MS);
    const error = await rejection;
    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'vocabulary_unavailable' },
    });
  });

  it.each([
    ...failures,
    ['a spent quota', [new Response('', { status: 429, headers: { 'retry-after': '60' } })]],
  ] as [string, Reply[]][])(
    'leaves a filter value unchecked and as written after %s',
    async (_case, replies) => {
      hub.on(PATHS.model, ...replies);
      const resolved = store().resolve('model', 'license', ' Apache 2.0 ', never);
      await vi.advanceTimersByTimeAsync(15 * SECOND_MS);
      expect(await resolved).toEqual({
        input: 'Apache 2.0',
        kind: 'license',
        otherCodes: [],
        repoType: 'model',
        status: 'unchecked',
        suggestions: [],
        value: 'Apache 2.0',
      });
    },
  );

  it('gives an unchecked value in its plain form, the one a list could have confirmed', async () => {
    hub.on(PATHS.model, new Response('', { status: 401 }));
    expect(
      await store().resolve('model', 'license', '\u201cApache\u20112.0\u201d', never),
    ).toMatchObject({
      input: '\u201cApache\u20112.0\u201d',
      status: 'unchecked',
      value: 'Apache-2.0',
    });
  });

  it('drops the prefix of an unchecked value, since the search adds it back', async () => {
    hub.on(PATHS.model, new Response('', { status: 401 }));
    expect(await store().resolve('model', 'license', 'license:mit', never)).toMatchObject({
      status: 'unchecked',
      value: 'mit',
    });
  });

  it('fails a lookup as rate_limited, with the wait, when the quota is spent', async () => {
    hub.on(
      PATHS.model,
      new Response('', { status: 429, headers: { ratelimit: '"api";r=0;t=118' } }),
    );
    expect(await rejectionOf(store().get('model', 'license', never))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 118 },
    });
  });

  it('leaves out an entry whose value starts or ends with a space, which no filter can hold', async () => {
    hub.on(
      PATHS.model,
      Response.json({
        license: [
          { id: 'license:apache-2.0', label: 'apache-2.0', type: 'license' },
          { id: 'license: apache-2.0', label: ' apache-2.0', type: 'license' },
        ],
      }),
    );
    const { entries } = await store().get('model', 'license', never);
    expect(entries.map(({ tag }) => tag)).toEqual(['license:apache-2.0']);
  });

  it('is asked for again by the next call', async () => {
    const vocabularies = store();
    hub.on(PATHS.model, new Response('', { status: 401 }), recordedList('model', 'license'));
    await rejectionOf(vocabularies.get('model', 'license', never));
    expect((await vocabularies.get('model', 'license', never)).entries).toHaveLength(5);
  });

  it('is given 15 seconds, retries included', async () => {
    const settled = vi.fn();
    hub.on(PATHS.model, new Response('', { status: 503 }), hang);
    const rejection = rejectionOf(store().get('model', 'license', never));
    void rejection.then(settled);
    await vi.advanceTimersByTimeAsync(15 * SECOND_MS - 1);
    expect(hub.requests).toHaveLength(2);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await rejection).toMatchObject({ data: { reason: 'vocabulary_unavailable' } });
  });
});

describe('the day a list is kept', () => {
  const READ_AT = '2026-12-22T12:00:00.000Z';

  it('is answered from memory, for lookups and filters alike', async () => {
    const vocabularies = store();
    hub.on(PATHS.model, recordedList('model', 'license'));
    const first = await vocabularies.get('model', 'license', never);
    expect(first).toMatchObject({ fetchedAt: READ_AT, stale: false });

    vi.advanceTimersByTime(DAY_MS - 1);
    expect(await vocabularies.get('model', 'license', never)).toEqual(first);
    expect(await vocabularies.resolve('model', 'license', 'mit', never)).toMatchObject({
      status: 'listed',
    });
    expect(hub.requests).toHaveLength(1);
  });

  it('ends after 24 hours, with a new copy', async () => {
    const vocabularies = store();
    hub.on(PATHS.model, recordedList('model', 'license'), list('license', ['license:new', 'new']));
    await vocabularies.get('model', 'license', never);
    vi.advanceTimersByTime(DAY_MS);
    expect(await vocabularies.get('model', 'license', never)).toEqual({
      entries: [{ label: 'new', tag: 'license:new', value: 'new' }],
      fetchedAt: '2026-12-23T12:00:00.000Z',
      stale: false,
    });
  });

  it('is counted for each list on its own', async () => {
    const vocabularies = store();
    hub.on(PATHS.model, recordedList('model', 'license'), recordedList('model', 'language'));
    hub.on(PATHS.dataset, recordedList('dataset', 'license'));
    await vocabularies.get('model', 'license', never);
    await vocabularies.get('model', 'language', never);
    await vocabularies.get('dataset', 'license', never);
    expect(hub.requests.map(({ path, query }) => [path, query[0]?.[1]])).toEqual([
      [PATHS.model, 'license'],
      [PATHS.model, 'language'],
      [PATHS.dataset, 'license'],
    ]);
  });

  it('ends early when the store is cleared', async () => {
    const vocabularies = store();
    hub.on(PATHS.model, recordedList('model', 'license'), recordedList('model', 'license'));
    await vocabularies.get('model', 'license', never);
    vocabularies.clear();
    await vocabularies.get('model', 'license', never);
    expect(hub.requests).toHaveLength(2);
  });

  describe('when the refresh fails', () => {
    /** A store whose list is a day old and could not be refreshed. */
    async function staleStore(...failure: Reply[]) {
      const vocabularies = store();
      hub.on(PATHS.model, recordedList('model', 'license'));
      await vocabularies.get('model', 'license', never);
      await vi.advanceTimersByTimeAsync(DAY_MS);
      hub.on(PATHS.model, ...failure);
      const copy = vocabularies.get('model', 'license', never);
      await vi.advanceTimersByTimeAsync(15 * SECOND_MS);
      return { copy: await copy, vocabularies };
    }

    it.each<[string, Reply[]]>([
      ['a 401', [new Response('', { status: 401 })]],
      ['two 503s', [new Response('', { status: 503 }), new Response('', { status: 503 })]],
      ['a spent quota', [new Response('', { status: 429, headers: { 'retry-after': '60' } })]],
      ['a changed format', [Response.json({ license: 'moved' })]],
      ['no answer', [hang]],
    ])('serves the old copy and says it is stale: %s', async (_case, failure) => {
      const { copy, vocabularies } = await staleStore(...failure);
      expect(copy).toMatchObject({ fetchedAt: READ_AT, stale: true });
      expect(copy.entries).toHaveLength(5);
      expect(await vocabularies.resolve('model', 'license', 'Apache 2.0', never)).toMatchObject({
        status: 'listed',
        value: 'apache-2.0',
      });
    });

    it('waits 10 minutes before it asks again', async () => {
      const { vocabularies } = await staleStore(new Response('', { status: 401 }));
      // The refresh failed at once, and 15 seconds have passed since.
      await vi.advanceTimersByTimeAsync(10 * MINUTE_MS - 15 * SECOND_MS - 1);
      expect(await vocabularies.get('model', 'license', never)).toMatchObject({ stale: true });
      expect(hub.requests).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(1);
      hub.on(PATHS.model, recordedList('model', 'license'));
      expect(await vocabularies.get('model', 'license', never)).toMatchObject({
        fetchedAt: '2026-12-23T12:10:00.000Z',
        stale: false,
      });
    });
  });
});

describe('callers that need the same list at once', () => {
  /** A list request that is answered when the test says so. */
  function pendingList() {
    const { promise, resolve: answer } = Promise.withResolvers<Response>();
    hub.on(PATHS.model, () => promise);
    return () => answer(recordedList('model', 'license'));
  }

  it('share one request, lookups and filters alike', async () => {
    const vocabularies = store();
    const answer = pendingList();
    const calls = Promise.all([
      vocabularies.get('model', 'license', never),
      vocabularies.get('model', 'license', never),
      vocabularies.resolve('model', 'license', 'MIT', never),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    answer();
    const [first, second, resolved] = await calls;
    expect(second).toEqual(first);
    expect(resolved).toMatchObject({ status: 'listed', value: 'mit' });
    expect(hub.requests).toHaveLength(1);
  });

  it.each(['lookup', 'filter'])('are not failed by one that leaves: %s', async (leaver) => {
    const vocabularies = store();
    const answer = pendingList();
    const leaving = new AbortController();
    const reason = new Error('the caller went away');
    const left = rejectionOf(
      leaver === 'lookup'
        ? vocabularies.get('model', 'license', leaving.signal)
        : vocabularies.resolve('model', 'license', 'mit', leaving.signal),
    );
    const stayed = vocabularies.get('model', 'license', never);
    await vi.advanceTimersByTimeAsync(0);
    leaving.abort(reason);
    expect(await left).toBe(reason);
    answer();
    expect((await stayed).entries).toHaveLength(5);
    expect(hub.requests).toHaveLength(1);
  });

  it('get the list later even when the only one that waited has left', async () => {
    const vocabularies = store();
    const answer = pendingList();
    const leaving = new AbortController();
    const left = rejectionOf(vocabularies.get('model', 'license', leaving.signal));
    await vi.advanceTimersByTimeAsync(0);
    leaving.abort(new Error('the caller went away'));
    await left;
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect((await vocabularies.get('model', 'license', never)).entries).toHaveLength(5);
    expect(hub.requests).toHaveLength(1);
  });

  it('send nothing when the caller has already left', async () => {
    const reason = new Error('the caller went away');
    const signal = AbortSignal.abort(reason);
    expect(await rejectionOf(store().get('model', 'license', signal))).toBe(reason);
    expect(await rejectionOf(store().resolve('model', 'license', 'mit', signal))).toBe(reason);
    expect(hub.requests).toEqual([]);
  });

  it('all fail together, and the next one starts afresh', async () => {
    const vocabularies = store();
    hub.on(PATHS.model, new Response('', { status: 401 }), recordedList('model', 'license'));
    const failures = await Promise.all([
      rejectionOf(vocabularies.get('model', 'license', never)),
      rejectionOf(vocabularies.get('model', 'license', never)),
    ]);
    expect(failures).toMatchObject([
      { data: { reason: 'vocabulary_unavailable' } },
      { data: { reason: 'vocabulary_unavailable' } },
    ]);
    expect((await vocabularies.get('model', 'license', never)).entries).toHaveLength(5);
    expect(hub.requests).toHaveLength(2);
  });
});
