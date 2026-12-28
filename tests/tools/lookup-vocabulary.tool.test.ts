/**
 * @fileoverview Tests for hfhub_lookup_vocabulary, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/lookup-vocabulary.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import datasetLists from '../fixtures/huggingface-hub/vocabulary-datasets.json' with {
  type: 'json',
};
import modelLists from '../fixtures/huggingface-hub/vocabulary-models.json' with { type: 'json' };
import {
  advertisedInput,
  callList,
  callTool,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  quotaSpent,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const MODEL_LISTS_PATH = '/api/models-tags-by-type';

const hub = useHub();
const importTool = () => import('@/mcp-server/tools/definitions/lookup-vocabulary.tool.js');
const { lookupVocabulary } = await hub.load(importTool);
const strict = await hub.load(importTool, { clampLimits: false });

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_name_filter:
    'Pass a visible name fragment in name_contains, or omit it to list all entries.',
  unsupported_kind:
    'Call hfhub_lookup_vocabulary with repo_type dataset, or choose task, library, license, language, or other for models.',
  vocabulary_unavailable:
    'Call hfhub_lookup_vocabulary again in a minute, or search with your best value: hfhub_search_models and hfhub_search_datasets also send a value they cannot check.',
  invalid_cursor:
    'Repeat hfhub_lookup_vocabulary with the same arguments that returned this cursor, or omit cursor to start from the first page.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_lookup_vocabulary again with the same arguments.',
} as const;

const KINDS = [
  'task',
  'subtask',
  'library',
  'license',
  'language',
  'modality',
  'format',
  'size_category',
  'other',
];

/** What `content[]` must show for an entry. */
const shown = ({ value, ...fields }: { value: string }) => ({
  title: value,
  fields: shownAs(fields, { label: 'Label', tag: 'Tag', group: 'Group' }),
  prose: [],
});

/** `count` made-up languages, `x0` onward. */
const languages = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `x${index}`, label: `Language ${index}` }));

const NOON = '2026-12-22T12:00:00.000Z';

/** Stops the clock at noon. Timers run on. */
const stopClock = () => vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOON) });
const HOURS = 60 * 60 * 1_000;

afterEach(() => {
  vi.useRealTimers();
});

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(lookupVocabulary).toMatchObject({
      name: 'hfhub_lookup_vocabulary',
      title: 'Look up Hub tag values',
      description:
        'List the tag values the Hugging Face Hub publishes for models or datasets: tasks, subtasks, libraries, licenses, languages, modalities, file formats, row-count buckets, and other tags. Use it to find the exact value for a search filter, or to decode a tag seen on a repository. Narrow the list with name_contains, which matches values, labels, and tags, so "Japanese" finds ja. The lists are the Hub\'s own and are not complete: a value missing here, a library above all, can still be in use.',
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(
        lookupVocabulary.errors?.map((entry) => [entry.reason, entry.recovery]) ?? [],
      ),
    ).toEqual(RECOVERY);
  });

  it.each([
    ['by default', lookupVocabulary],
    ['in strict mode', strict.lookupVocabulary],
  ])('advertises its inputs, and no maximum on limit, %s', (_mode, tool) => {
    const { properties, ...root } = advertisedInput(tool);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      required: ['repo_type', 'kind'],
      additionalProperties: false,
    });
    const text = { type: 'string' };
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      repo_type: described({ ...text, enum: ['model', 'dataset'] }),
      kind: described({ ...text, enum: KINDS }),
      name_contains: described({ ...text, maxLength: 200 }),
      limit: described({ type: 'integer', minimum: 1, default: 25 }),
      cursor: described({ ...text, maxLength: 6_000 }),
    });
  });
});

describe('lists', () => {
  it.each([
    ['model', 'task', 'pipeline_tag', 'task'],
    ['model', 'library', 'library', 'library'],
    ['model', 'license', 'license', 'license'],
    ['model', 'language', 'language', 'language'],
    ['model', 'other', 'other', 'tags'],
    ['dataset', 'task', 'task_categories', 'task'],
    ['dataset', 'subtask', 'task_ids', 'tags'],
    ['dataset', 'library', 'library', 'tags'],
    ['dataset', 'license', 'license', 'license'],
    ['dataset', 'language', 'language', 'language'],
    ['dataset', 'modality', 'modality', 'modality'],
    ['dataset', 'format', 'format', 'format'],
    ['dataset', 'size_category', 'size_categories', 'size_category'],
    ['dataset', 'other', 'other', 'tags'],
  ] as const)('reads the %s %s list, whose values go to a search input', async (...row) => {
    const [repoType, kind, listName, filterInput] = row;
    const lists: Record<string, { id: string }[]> =
      repoType === 'model' ? modelLists : datasetLists;
    hub.answerTagLists(repoType, lists);
    const { content, data } = await callList(lookupVocabulary, { repo_type: repoType, kind });

    expect(hub.tagListRequests()).toEqual([listName]);
    expect(data).toMatchObject({ repo_type: repoType, kind, filter_input: filterInput });
    // The recorded model licenses end with a mistyped "license: apache-2.0", which is left out.
    const usable = lists[listName]?.map(({ id }) => id).filter((id) => !id.includes(': '));
    expect(data.entries.map(({ tag }) => tag)).toEqual(usable);
    expect(data.totalCount).toBe(usable?.length);
    expect(content.opening).toEqual({
      Type: repoType,
      Kind: kind,
      'Search input': filterInput,
      'Read from the Hub': data.fetched_at,
    });
    expect(content.rows).toEqual(data.entries.map(shown));
    // A value for `tags` is the whole tag; any other goes without the prefix.
    for (const { tag, value } of data.entries) {
      expect(value).toBe(
        filterInput === 'tags'
          ? tag
          : tag.replace(
              /^(?:task_categories|size_categories|license|language|modality|format):/,
              '',
            ),
      );
    }
  });

  it('gives a value, a label, a tag, and a task family', async () => {
    hub.answerTagLists('dataset', datasetLists);
    const { data } = await callList(lookupVocabulary, { repo_type: 'dataset', kind: 'task' });
    expect(data.entries).toStrictEqual([
      {
        value: 'text-classification',
        label: 'text-classification',
        tag: 'task_categories:text-classification',
        group: 'nlp',
      },
      {
        value: 'token-classification',
        label: 'token-classification',
        tag: 'task_categories:token-classification',
        group: 'nlp',
      },
    ]);
  });

  it('writes a header and one line for each entry', async () => {
    stopClock();
    hub.answerTagLists('dataset', datasetLists);
    const { blocks } = await callTool(lookupVocabulary, {
      repo_type: 'dataset',
      kind: 'size_category',
      limit: 2,
    });
    expect(blocks[0]?.split('\n').slice(0, 4)).toEqual([
      `**Type:** dataset | **Kind:** size_category | **Search input:** \`size_category\` | **Read from the Hub:** ${NOON}`,
      '',
      '- `n<1K` | **Label:** < 1K | **Tag:** `size_categories:n<1K`',
      '- `100K<n<1M` | **Label:** 100K - 1M | **Tag:** `size_categories:100K<n<1M`',
    ]);
    expect(blocks[1]?.trim()).toBe('**3 total**');
  });

  it('says when the copy was read, and reads a list once a day', async () => {
    stopClock();
    hub.answerTagLists('model', modelLists);
    const args = { repo_type: 'model', kind: 'library' };
    expect((await callList(lookupVocabulary, args)).data.fetched_at).toBe(NOON);

    vi.setSystemTime(Date.parse(NOON) + 24 * HOURS - 1);
    expect((await callList(lookupVocabulary, args)).data.fetched_at).toBe(NOON);
    expect(hub.tagListRequests()).toEqual(['library']);

    vi.setSystemTime(Date.parse(NOON) + 24 * HOURS);
    const { data } = await callList(lookupVocabulary, args);
    expect(data.fetched_at).toBe('2026-12-23T12:00:00.000Z');
    expect(data).not.toHaveProperty('notice');
    expect(hub.tagListRequests()).toEqual(['library', 'library']);
  });

  it('carries text that looks like Markdown unchanged in every field', async () => {
    const label = HOSTILE_TEXT;
    hub.answerTagLists('model', {
      other: [
        { id: HOSTILE_LINE, label, subType: HOSTILE_TEXT },
        { id: HOSTILE_TEXT, label },
        { id: 'moe', label: 'Mixture of Experts' },
      ],
    });
    const { content, data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'other',
    });
    expect(data.entries).toStrictEqual([
      { value: HOSTILE_LINE, label, tag: HOSTILE_LINE, group: HOSTILE_TEXT },
      { value: HOSTILE_TEXT, label, tag: HOSTILE_TEXT },
      { value: 'moe', label: 'Mixture of Experts', tag: 'moe' },
    ]);
    expect(Object.keys(data.entries[0] ?? {}).sort()).toEqual(
      Object.keys(lookupVocabulary.output.shape.entries.element.shape).sort(),
    );
    expect(content.rows).toEqual(data.entries.map(shown));
  });
});

describe('inputs', () => {
  it.each([
    [{ repo_type: 'Models', kind: 'Task' }, ['pipeline_tag']],
    [{ repo_type: ' dataset ', kind: 'size category' }, ['size_categories']],
    [{ repo_type: 'DATASETS', kind: 'Size-Category' }, ['size_categories']],
  ])('folds the spelling of an enum: %j', async (args, listNames) => {
    hub.answerTagLists('model', modelLists);
    hub.answerTagLists('dataset', datasetLists);
    await callList(lookupVocabulary, args);
    expect(hub.tagListRequests()).toEqual(listNames);
  });

  it('reads blank optional inputs as unset', async () => {
    hub.answerTagLists('model', modelLists);
    const { data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'library',
      name_contains: ' ',
      limit: '',
      cursor: '',
    });
    expect(data.entries).toHaveLength(5);
  });

  it.each([
    [{ kind: 'task' }, 'repo_type'],
    [{ repo_type: 'model' }, 'kind'],
    [{ repo_type: '', kind: 'task' }, 'repo_type'],
    [{ repo_type: 'space', kind: 'task' }, 'repo_type'],
    [{ repo_type: 'model', kind: 'architecture' }, 'kind'],
    [{ repo_type: 'model', kind: 'task', limit: 0 }, 'limit'],
    [{ repo_type: 'model', kind: 'task', name_contains: 'x'.repeat(201) }, 'name_contains'],
    [{ repo_type: 'model', kind: 'task', cursor: 'x'.repeat(6_001) }, 'cursor'],
  ])('refuses arguments outside the schema without a request: %j', async (args, field) => {
    const failure = await failTool(lookupVocabulary, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(field);
    expect(hub.tagListRequests()).toEqual([]);
  });
});

describe('name_contains', () => {
  it('refuses an empty folded filter before fetching the vocabulary', async () => {
    const failure = await failTool(lookupVocabulary, {
      repo_type: 'model',
      kind: 'language',
      name_contains: '\u0301',
    });
    expectFailure(failure, {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_name_filter',
      recovery: RECOVERY.invalid_name_filter,
    });
    expect(hub.tagListRequests()).toEqual([]);
  });

  it.each([
    ['a label', 'Japanese', ['ja', 'jpn']],
    ['a name and a standalone combining mark', 'Japanese \u0301', ['ja', 'jpn']],
    ['a value', 'jpn', ['jpn']],
    ['any case', 'JAPANESE', ['ja', 'jpn']],
    ['every word', 'norwegian bokm', ['nb']],
    ['text without its accents', 'maori', ['mi']],
    ['a pasted dash and quotes', '\u201cnorwegian\u201d bokm\u00e5l', ['nb']],
  ])('matches %s', async (_case, words, values) => {
    hub.answerTagLists('model', modelLists);
    const { data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'language',
      name_contains: words,
    });
    expect(data.entries.map(({ value }) => value)).toEqual(values);
    expect(data.totalCount).toBe(values.length);
    expect(data).not.toHaveProperty('notice');
  });

  /** Languages whose names hold an apostrophe, in each of the characters the Hub writes one with. */
  const APOSTROPHES = [
    { id: 'quc', label: "K'iche'" },
    { id: 'mtk', label: "Mbe'" },
    { id: 'myx', label: 'Mbere' },
    { id: 'gwi', label: 'Gwichʼin' },
    { id: 'nqo', label: 'N’Ko' },
    { id: 'nka', label: 'Nkoya' },
  ];

  it.each([
    ['a name to its last apostrophe', "Mbe'", ['mtk']],
    ['an apostrophe alone', "'", ['quc', 'mtk', 'gwi', 'nqo']],
    ['any apostrophe for any other', 'n\u2019ko', ['nqo']],
  ])('looks for %s as it is written', async (_case, words, values) => {
    hub.answerTagLists('model', { language: APOSTROPHES });
    const { data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'language',
      name_contains: words,
    });
    expect(data.entries.map(({ value }) => value)).toEqual(values);
  });

  it('says that nothing matched quotes alone, and does not list everything', async () => {
    hub.answerTagLists('model', modelLists);
    const { data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'license',
      name_contains: '\u201c\u201d',
    });
    expect(data).toMatchObject({ entries: [], totalCount: 0 });
    expect(data.notice).toMatch(/^No license contains "''"\. /);
  });

  it.each([
    ['model', 'license', 'license:mit', 'mit'],
    ['dataset', 'language', 'language:jpn', 'jpn'],
  ])('decodes a tag as a %s record shows it (%s list, %s)', async (repo_type, kind, tag, value) => {
    hub.answerTagLists('model', modelLists);
    hub.answerTagLists('dataset', {
      language: [{ id: 'language:jpn', label: 'Japanese', type: 'language' }],
    });
    const { data } = await callList(lookupVocabulary, { repo_type, kind, name_contains: tag });
    expect(data.entries).toMatchObject([{ tag, value }]);
  });

  it('says that nothing matched, and how many entries the list has', async () => {
    hub.answerTagLists('model', modelLists);
    const { content, data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'license',
      name_contains: 'gpl',
    });
    expect(data).toMatchObject({
      entries: [],
      totalCount: 0,
      notice:
        'No license contains "gpl". Call hfhub_lookup_vocabulary without name_contains to list all 5.',
    });
    expect(data).not.toHaveProperty('next_cursor');
    expect(content.rows).toEqual([]);
  });

  it('escapes caller text in the notice', async () => {
    hub.answerTagLists('model', modelLists);
    const { data } = await callList(lookupVocabulary, {
      repo_type: 'model',
      kind: 'task',
      name_contains: '`a` [b](c) | <d>',
    });
    expect(data.notice).toBe(
      'No task contains "\\`a\\` \\[b\\](c) \\| \\<d>". Call hfhub_lookup_vocabulary without name_contains to list all 9.',
    );
  });
});

describe('pages', () => {
  const ARGS = { repo_type: 'model', kind: 'language' };

  it('gives 25 entries by default, the full count, and a cursor', async () => {
    hub.answerTagLists('model', { language: languages(60) });
    const { data } = await callList(lookupVocabulary, ARGS);
    expect(data.entries).toHaveLength(25);
    expect(data.totalCount).toBe(60);
    expect(data.next_cursor).toMatch(/^[\w-]+$/);
    expect(data).not.toHaveProperty('notice');
  });

  it('walks a list to its end from one request, each entry once', async () => {
    hub.answerTagLists('model', { language: languages(60) });
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const { data } = await callList(lookupVocabulary, { ...ARGS, cursor });
      pages.push(data.entries.map(({ value }) => value));
      expect(data.totalCount).toBe(60);
      cursor = data.next_cursor;
    } while (cursor !== undefined);
    expect(pages.map((page) => page.length)).toEqual([25, 25, 10]);
    expect(pages.flat()).toEqual(languages(60).map(({ id }) => id));
    expect(hub.tagListRequests()).toEqual(['language']);
  });

  it('gives no cursor on a full page that ends the list', async () => {
    hub.answerTagLists('model', { language: languages(25) });
    const { data } = await callList(lookupVocabulary, ARGS);
    expect(data.entries).toHaveLength(25);
    expect(data).not.toHaveProperty('next_cursor');
  });

  it.each([
    ['by default', lookupVocabulary],
    ['in strict mode', strict.lookupVocabulary],
  ])('gives the whole list at once when limit allows it, %s', async (_mode, tool) => {
    hub.answerTagLists('model', { language: languages(8_340) });
    const { content, data } = await callList(tool, { ...ARGS, limit: 100_000 });
    expect(data.entries).toHaveLength(8_340);
    expect(content.rows).toHaveLength(8_340);
    expect(data).not.toHaveProperty('next_cursor');
    expect(data).not.toHaveProperty('notice');
  });

  it('pages what name_contains leaves', async () => {
    hub.answerTagLists('model', { language: languages(60) });
    const args = { ...ARGS, name_contains: 'x1', limit: 6 };
    const first = await callList(lookupVocabulary, args);
    expect(first.data.entries.map(({ value }) => value)).toEqual([
      'x1',
      'x10',
      'x11',
      'x12',
      'x13',
      'x14',
    ]);
    const second = await callList(lookupVocabulary, { ...args, cursor: first.data.next_cursor });
    expect(second.data.entries.map(({ value }) => value)).toEqual([
      'x15',
      'x16',
      'x17',
      'x18',
      'x19',
    ]);
    expect(second.data.totalCount).toBe(11);
    expect(second.data).not.toHaveProperty('next_cursor');
  });

  it('says that a page past the end of a list that has shrunk is empty', async () => {
    stopClock();
    hub.answer(
      MODEL_LISTS_PATH,
      json({ language: languages(30) }),
      json({ language: languages(20) }),
    );
    const first = await callList(lookupVocabulary, ARGS);
    vi.setSystemTime(Date.parse(NOON) + 25 * HOURS);
    const { data } = await callList(lookupVocabulary, { ...ARGS, cursor: first.data.next_cursor });
    expect(data).toMatchObject({
      entries: [],
      totalCount: 20,
      notice: 'This page is empty: the previous page was the last.',
    });
    expect(data).not.toHaveProperty('next_cursor');
  });
});

describe('cursor', () => {
  const ARGS = { repo_type: 'dataset', kind: 'language', name_contains: 'x' };

  async function firstPage() {
    hub.answerTagLists('dataset', { language: languages(60), license: languages(60) });
    hub.answerTagLists('model', { language: languages(60) });
    const { data } = await callList(lookupVocabulary, ARGS);
    return data.next_cursor;
  }

  it('may change its limit, and the spelling of an argument', async () => {
    const cursor = await firstPage();
    const { data } = await callList(lookupVocabulary, {
      repo_type: 'Datasets',
      kind: 'Language',
      name_contains: ' x ',
      limit: 2,
      cursor,
    });
    expect(data.entries.map(({ value }) => value)).toEqual(['x25', 'x26']);
    expect(data.next_cursor).toBeDefined();
  });

  it('is good for the same words with pasted quotes', async () => {
    const cursor = await firstPage();
    const { data } = await callList(lookupVocabulary, {
      ...ARGS,
      name_contains: '\u201cx\u201d',
      limit: 1,
      cursor,
    });
    expect(data.entries.map(({ value }) => value)).toEqual(['x25']);
  });

  it.each([
    [{ repo_type: 'model' }],
    [{ kind: 'license' }],
    [{ name_contains: 'x1' }],
    [{ name_contains: '' }],
  ])('is refused, without a request, once %j changes', async (change) => {
    const cursor = await firstPage();
    const failure = await failTool(lookupVocabulary, { ...ARGS, ...change, cursor });
    expectFailure(failure, {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_cursor',
      recovery: RECOVERY.invalid_cursor,
    });
    expect(hub.tagListRequests()).toEqual(['language']);
  });

  it('is refused when it is not one this tool gave', async () => {
    const failure = await failTool(lookupVocabulary, { ...ARGS, cursor: 'garbage' });
    expectFailure(failure, {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_cursor',
      recovery: RECOVERY.invalid_cursor,
    });
    expect(hub.tagListRequests()).toEqual([]);
  });
});

describe('a list that cannot be refreshed', () => {
  const STALE =
    'The Hub could not be reached to refresh this list; this is the copy read at 2026-12-22T12:00:00.000Z.';

  it('is served from the old copy, with a notice, until a refresh succeeds', async () => {
    stopClock();
    const old = [{ id: 'gguf', label: 'GGUF' }];
    const fresh = [...old, { id: 'mlx', label: 'MLX' }];
    hub.answer(
      MODEL_LISTS_PATH,
      json({ library: old }),
      new Response('', { status: 404 }),
      json({ library: fresh }),
    );
    const args = { repo_type: 'model', kind: 'library' };
    await callList(lookupVocabulary, args);

    vi.setSystemTime(Date.parse(NOON) + 25 * HOURS);
    const stale = await callList(lookupVocabulary, args);
    expect(stale.data).toMatchObject({
      entries: [{ value: 'gguf', label: 'GGUF', tag: 'gguf' }],
      totalCount: 1,
      fetched_at: NOON,
      notice: STALE,
    });

    // The next refresh waits 10 minutes.
    const again = await callList(lookupVocabulary, { ...args, name_contains: 'mlx' });
    expect(again.data.notice).toBe(
      `No library contains "mlx". Call hfhub_lookup_vocabulary without name_contains to list all 1. ${STALE}`,
    );
    expect(hub.tagListRequests()).toHaveLength(2);

    vi.setSystemTime(Date.parse(NOON) + 25 * HOURS + 10 * 60 * 1_000);
    const { data } = await callList(lookupVocabulary, args);
    expect(data.entries).toHaveLength(2);
    expect(data).not.toHaveProperty('notice');
  });
});

describe('failures', () => {
  it.each(['subtask', 'modality', 'format', 'size_category'])(
    'gives unsupported_kind for the %s list of models, without a request',
    async (kind) => {
      const failure = await failTool(lookupVocabulary, { repo_type: 'model', kind });
      expectFailure(failure, {
        code: JsonRpcErrorCode.ValidationError,
        reason: 'unsupported_kind',
        recovery: RECOVERY.unsupported_kind,
      });
      expect(hub.tagListRequests()).toEqual([]);
    },
  );

  it('gives vocabulary_unavailable when the Hub is down, and loads the list on a later call', async () => {
    vi.useFakeTimers();
    hub.answer(
      MODEL_LISTS_PATH,
      new Response('', { status: 503 }),
      new Response('', { status: 503 }),
      json({ library: [{ id: 'gguf', label: 'GGUF' }] }),
    );
    const args = { repo_type: 'model', kind: 'library' };
    const pending = failTool(lookupVocabulary, args);
    await vi.advanceTimersByTimeAsync(15_000);
    const failure = await pending;
    expectFailure(failure, {
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'vocabulary_unavailable',
      recovery: RECOVERY.vocabulary_unavailable,
    });
    expect(failure.data.retryable).toBe(true);

    vi.useRealTimers();
    expect((await callList(lookupVocabulary, args)).data.entries).toHaveLength(1);
  });

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(MODEL_LISTS_PATH, quotaSpent(118));
    const failure = await failTool(lookupVocabulary, { repo_type: 'model', kind: 'task' });
    expectFailure(failure, {
      code: JsonRpcErrorCode.RateLimited,
      reason: 'rate_limited',
      recovery: RECOVERY.rate_limited,
    });
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });
});
