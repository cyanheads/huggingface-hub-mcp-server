/**
 * @fileoverview Tests for hfhub_search_datasets, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/search-datasets.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import datasetsPage from '../fixtures/huggingface-hub/search-datasets.json' with { type: 'json' };
import tagLists from '../fixtures/huggingface-hub/vocabulary-datasets.json' with { type: 'json' };
import {
  advertisedInput,
  callList,
  callTool,
  expectFailure,
  failTool,
  filtersOf,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  json,
  quotaSpent,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const PATH = '/api/datasets';
const HUB_TOKEN = 'eyIkb3IiOlt7ImRvd25sb2FkcyI6MTQ5NjMxNywiX2lkIjp7+/fX1dfQ==';

const hub = useHub();
const importTool = () => import('@/mcp-server/tools/definitions/search-datasets.tool.js');
const { searchDatasets } = await hub.load(importTool);
const strict = await hub.load(importTool, { clampLimits: false });

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_author:
    'Pass the namespace before the slash as author, or the whole repository ID as query.',
  invalid_filter:
    'Pass a value after the prefix or omit the filter. Check hfhub_lookup_vocabulary for values.',
  invalid_query:
    'Pass a word from the repository ID as query, or omit query to search with the other filters alone, then call hfhub_search_datasets again.',
  invalid_arxiv_id:
    'Pass arxiv_id as four digits, a dot, and four or five digits, such as 2401.12345, then call hfhub_search_datasets again.',
  invalid_cursor:
    'Repeat hfhub_search_datasets with the same arguments that returned this cursor, or omit cursor to start from the first page.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_search_datasets again with the same arguments.',
} as const;

const refused = (reason: keyof typeof RECOVERY) => ({
  code: JsonRpcErrorCode.ValidationError,
  reason,
  recovery: RECOVERY[reason],
});

/** The label of each output field but the ID, which is the row's heading, and the description under it. */
const LABELS = {
  tasks: 'Tasks',
  licenses: 'License',
  gated: 'Gated',
  size_category: 'Rows',
  main_branch_bytes: 'Main branch size',
  modalities: 'Modalities',
  formats: 'Formats',
  languages: 'Languages',
  languages_count: 'Languages in all',
  downloads_30d: 'Downloads (30 days)',
  downloads_all_time: 'Downloads (all time)',
  likes: 'Likes',
  trending_score: 'Trending score',
  created_at: 'Created',
  last_modified: 'Modified',
};

const shown = ({
  description,
  repo_id,
  ...fields
}: {
  description?: string | undefined;
  repo_id: string;
}) => ({
  title: repo_id,
  fields: shownAs(fields, LABELS),
  prose: description === undefined ? [] : [description],
});

const SIZE_CATEGORIES = [
  'n<1K',
  '1K<n<10K',
  '10K<n<100K',
  '100K<n<1M',
  '1M<n<10M',
  '10M<n<100M',
  '100M<n<1B',
  '1B<n<10B',
  '10B<n<100B',
  '100B<n<1T',
  'n>1T',
];

/** Runs a search that matches one dataset, and gives back what it sent. */
async function searchFor(args: Record<string, unknown>) {
  hub.answerTagLists('dataset', tagLists);
  hub.answer(PATH, json([{ id: 'a/b' }]));
  const { data } = await callList(searchDatasets, args);
  const url = hub.requests().at(-1);
  return { data, sent: filtersOf(url), url };
}

/** Runs a search that matches nothing. */
async function matchNothing(args: Record<string, unknown>) {
  hub.answerTagLists('dataset', tagLists);
  hub.answer(PATH, json([]));
  return (await callList(searchDatasets, args)).data;
}

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(searchDatasets).toMatchObject({
      name: 'hfhub_search_datasets',
      title: 'Search Hub datasets',
      description:
        "Search public datasets on the Hugging Face Hub by task, language, license, row-count bucket, modality, file format, author, paper, or gating, and rank them by downloads, likes, trend, date, or size in bytes. Filters combine with AND. The query matches words in repository IDs, not descriptions. Each row gives the dataset's description excerpt, tasks, declared licenses, row-count bucket, size in bytes, formats, languages, gating, and downloads. A row shows the first 10 languages; for the rest, call hfhub_get_repo with full_lists. The Hub reports no match total; next_cursor can lead to an empty page. Get exact filter values from hfhub_lookup_vocabulary with repo_type dataset, and open one dataset with hfhub_get_repo. To find benchmarks that have a leaderboard, pass benchmark:official in tags; hfhub_get_repo reads the leaderboard.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(
        searchDatasets.errors?.map((entry) => [entry.reason, entry.recovery]) ?? [],
      ),
    ).toEqual(RECOVERY);
  });

  it('advertises every input as optional, with no maximum on a number', () => {
    const { properties, ...root } = advertisedInput(searchDatasets);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      additionalProperties: false,
    });
    const text = { type: 'string' };
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      query: described({ ...text, maxLength: 200 }),
      author: described({ ...text, maxLength: 96 }),
      task: described({ ...text, maxLength: 200 }),
      language: described({ ...text, maxLength: 200 }),
      license: described({ ...text, maxLength: 200 }),
      size_category: described({ ...text, enum: SIZE_CATEGORIES }),
      modality: described({ ...text, maxLength: 200 }),
      format: described({ ...text, maxLength: 200 }),
      arxiv_id: described({ ...text, maxLength: 300 }),
      gated: described({ type: 'boolean' }),
      tags: described({ type: 'array', items: { ...text, maxLength: 300 }, maxItems: 10 }),
      sort: described({
        ...text,
        enum: ['downloads', 'likes', 'trending', 'created', 'modified', 'size'],
        default: 'downloads',
      }),
      limit: described({ type: 'integer', minimum: 1, default: 10 }),
      cursor: described({ ...text, maxLength: 6_000 }),
    });
  });
});

describe('request', () => {
  it('asks for the 10 most downloaded datasets and every field a row shows', async () => {
    const { data, url } = await searchFor({});
    expect([...(url?.searchParams ?? [])].map((param) => param.join('=')).sort()).toEqual([
      'expand[]=createdAt',
      'expand[]=description',
      'expand[]=downloads',
      'expand[]=downloadsAllTime',
      'expand[]=gated',
      'expand[]=lastModified',
      'expand[]=likes',
      'expand[]=mainSize',
      'expand[]=private',
      'expand[]=tags',
      'expand[]=trendingScore',
      'limit=10',
      'sort=downloads',
    ]);
    expect(data).toMatchObject({ appliedSort: 'downloads', appliedFilters: [] });
  });

  const EACH_FILTER: [Record<string, unknown>, string[], string[]][] = [
    [{ query: 'squad v2' }, ['search=squad v2'], ['query=squad v2']],
    [{ author: 'rajpurkar' }, ['author=rajpurkar'], ['author=rajpurkar']],
    [
      { task: 'text-classification' },
      ['filter=task_categories:text-classification'],
      ['task=text-classification'],
    ],
    [{ language: 'ja' }, ['filter=language:ja'], ['language=ja']],
    [{ license: 'mit' }, ['filter=license:mit'], ['license=mit']],
    [
      { size_category: '1K<n<10K' },
      ['filter=size_categories:1K<n<10K'],
      ['size_category=1K<n<10K'],
    ],
    [{ modality: 'timeseries' }, ['filter=modality:timeseries'], ['modality=timeseries']],
    [{ format: 'parquet' }, ['filter=format:parquet'], ['format=parquet']],
    [{ arxiv_id: '1609.07843' }, ['filter=arxiv:1609.07843'], ['arxiv_id=1609.07843']],
    [{ gated: true }, ['gated=true'], ['gated=true']],
    [{ gated: false }, ['gated=false'], ['gated=false']],
    [
      { tags: ['library:pandas', 'task_ids:extractive-qa'] },
      ['filter=library:pandas', 'filter=task_ids:extractive-qa'],
      ['tags=library:pandas', 'tags=task_ids:extractive-qa'],
    ],
  ];

  it.each(EACH_FILTER)('sends %j alone', async (args, sent, appliedFilters) => {
    const search = await searchFor(args);
    expect(search.sent).toEqual(sent);
    expect(search.data.appliedFilters).toEqual(appliedFilters);
  });

  it('sends every filter at once', async () => {
    const { data, sent } = await searchFor({
      query: 'wiki',
      author: 'Salesforce',
      task: 'Token Classification',
      language: 'Japanese',
      license: 'Apache 2.0',
      size_category: '1m<n<10m',
      modality: 'Text',
      format: 'Traces',
      arxiv_id: 'https://arxiv.org/abs/1609.07843v1',
      gated: false,
      tags: ['library:pandas'],
    });
    expect(sent).toEqual([
      'author=Salesforce',
      'filter=arxiv:1609.07843',
      'filter=format:agent-traces',
      'filter=language:ja',
      'filter=library:pandas',
      'filter=license:apache-2.0',
      'filter=modality:text',
      'filter=size_categories:1M<n<10M',
      'filter=task_categories:token-classification',
      'gated=false',
      'search=wiki',
    ]);
    expect(data.appliedFilters).toEqual([
      'query=wiki',
      'author=Salesforce',
      'task=token-classification',
      'language=ja',
      'license=apache-2.0',
      'size_category=1M<n<10M',
      'modality=text',
      'format=agent-traces',
      'arxiv_id=1609.07843',
      'gated=false',
      'tags=library:pandas',
    ]);
  });

  it.each([
    ['downloads', 'downloads'],
    ['likes', 'likes'],
    ['trending', 'trendingScore'],
    ['created', 'createdAt'],
    ['modified', 'lastModified'],
    ['size', 'mainSize'],
  ])('sorts by %s as the Hub calls it', async (sort, key) => {
    const { data, url } = await searchFor({ sort });
    expect(url?.searchParams.getAll('sort')).toEqual([key]);
    expect(data.appliedSort).toBe(sort);
  });

  it.each(SIZE_CATEGORIES)('takes the bucket %s in any case and spacing', async (bucket) => {
    const written = ` ${bucket.toLowerCase().replace(/([<>])/g, ' $1 ')} `;
    expect((await searchFor({ size_category: written })).sent).toEqual([
      `filter=size_categories:${bucket}`,
    ]);
  });

  it('reads blank inputs as unset', async () => {
    const { data, sent, url } = await searchFor({
      query: '',
      author: ' ',
      task: '',
      language: '',
      license: '\t',
      size_category: '',
      modality: '',
      format: '',
      arxiv_id: '',
      gated: '',
      tags: [''],
      sort: '',
      limit: ' ',
      cursor: '',
    });
    expect(sent).toEqual([]);
    expect(url?.searchParams.get('sort')).toBe('downloads');
    expect(url?.searchParams.get('limit')).toBe('10');
    expect(data.appliedFilters).toEqual([]);
    expect(hub.tagListRequests()).toEqual([]);
  });

  it('takes a lone tag, and numbers and booleans sent as text', async () => {
    const { sent, url } = await searchFor({ tags: 'medical', limit: '40', gated: 'true' });
    expect(sent).toEqual(['filter=medical', 'gated=true']);
    expect(url?.searchParams.get('limit')).toBe('40');
  });

  it.each([
    [{ query: 'x'.repeat(201) }],
    [{ author: 'x'.repeat(97) }],
    [{ task: 'x'.repeat(201) }],
    [{ language: 'x'.repeat(201) }],
    [{ license: 'x'.repeat(201) }],
    [{ modality: 'x'.repeat(201) }],
    [{ format: 'x'.repeat(201) }],
    [{ arxiv_id: 'x'.repeat(301) }],
    [{ tags: 'x'.repeat(301) }],
    [{ cursor: 'x'.repeat(6_001) }],
    [{ sort: 'rows' }],
    [{ size_category: '5K' }],
    [{ limit: 0 }],
    [{ tags: Array.from({ length: 11 }, (_, index) => `tag-${index}`) }],
    [{ library: 'pandas' }],
  ])('refuses arguments outside the schema without a request: %j', async (args) => {
    const failure = await failTool(searchDatasets, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(Object.keys(args)[0]);
    expect(hub.requests()).toEqual([]);
  });
});

describe('filter values', () => {
  it.each([
    [{ task: 'task_categories:text-classification' }, 'task_categories:text-classification'],
    [{ license: 'license:CC BY 4.0' }, 'license:cc-by-4.0'],
    [{ language: 'language:ja' }, 'language:ja'],
    [{ language: 'French' }, 'language:fr'],
    [{ language: 'fra' }, 'language:fra'],
    [{ modality: 'Time-series' }, 'modality:timeseries'],
    [{ modality: '3D' }, 'modality:3d'],
    [{ format: 'format:JSON' }, 'format:json'],
    [{ format: 'webdataset' }, 'format:webdataset'],
    [{ license: 'unknown' }, 'license:unknown'],
    [{ task: '\u201ctext\u2011classification\u201d' }, 'task_categories:text-classification'],
    [{ modality: 'time\u2011series' }, 'modality:timeseries'],
    [{ format: '"parquet"' }, 'format:parquet'],
  ])('reads %j by the published lists', async (args, filter) => {
    expect((await searchFor(args)).sent).toEqual([`filter=${filter}`]);
  });

  it('reads the lists of datasets, each once', async () => {
    const args = {
      task: 'text-classification',
      language: 'ja',
      license: 'mit',
      modality: 'text',
      format: 'json',
    };
    await searchFor(args);
    await searchFor({ ...args, query: 'another' });
    expect(hub.tagListRequests().sort()).toEqual([
      'format',
      'language',
      'license',
      'modality',
      'task_categories',
    ]);
  });

  it('searches on when no list can be loaded', async () => {
    hub.answerTagLists('dataset', {
      task_categories: 404,
      language: 404,
      license: 404,
      modality: 404,
      format: 404,
    });
    hub.answer(PATH, json(datasetsPage));
    const { data } = await callList(searchDatasets, {
      task: 'robotics',
      language: 'language:en',
      license: 'mit',
      modality: 'video',
      format: 'parquet',
    });
    expect(data.datasets).toHaveLength(4);
    expect(data.notice).toBe(
      'The Hub\'s language list could not be loaded, so "en" was sent unchecked.',
    );
    expect(data.appliedFilters).toEqual([
      'task=robotics',
      'language=en',
      'license=mit',
      'modality=video',
      'format=parquet',
    ]);
  });
});

describe('rows', () => {
  it('gives each field the Hub has, on both surfaces', async () => {
    hub.answer(PATH, json(datasetsPage.slice(1, 2)));
    const { content, data } = await callList(searchDatasets);
    const description =
      'Dataset Card for "wikitext" The WikiText language modeling dataset is a collection of over 100 million tokens extracted from the set of verified Good and Featured articles on Wikipedia.';
    expect(data.datasets).toStrictEqual([
      {
        repo_id: 'Salesforce/wikitext',
        description,
        tasks: ['text-generation', 'fill-mask'],
        licenses: ['cc-by-sa-3.0', 'gfdl'],
        gated: 'no',
        size_category: '1M<n<10M',
        main_branch_bytes: 643_690_517,
        modalities: ['text'],
        formats: ['parquet'],
        languages: ['en'],
        downloads_30d: 4_398_134,
        downloads_all_time: 47_275_509,
        likes: 893,
        trending_score: 5,
        created_at: '2022-03-02T23:29:22.000Z',
        last_modified: '2024-01-04T16:49:18.000Z',
      },
    ]);
    expect(content.opening).toEqual({ 'Datasets on this page': '1' });
    expect(content.rows).toEqual([
      {
        title: 'Salesforce/wikitext',
        prose: [description],
        fields: {
          Tasks: 'text-generation, fill-mask',
          License: 'cc-by-sa-3.0, gfdl',
          Gated: 'no',
          Rows: '1M<n<10M',
          'Main branch size': '643690517 bytes',
          Modalities: 'text',
          Formats: 'parquet',
          Languages: 'en',
          'Downloads (30 days)': '4398134',
          'Downloads (all time)': '47275509',
          Likes: '893',
          'Trending score': '5',
          Created: '2022-03-02T23:29:22.000Z',
          Modified: '2024-01-04T16:49:18.000Z',
        },
      },
    ]);
  });

  it('puts the description first under the heading, and the bucket in a code span', async () => {
    hub.answer(PATH, json(datasetsPage.slice(1, 2)));
    const { blocks } = await callTool(searchDatasets);
    const [, heading, ...lines] = blocks[0]?.split('\n').filter(Boolean) ?? [];
    expect(heading).toBe('### Salesforce/wikitext');
    expect(lines[0]).toMatch(/^Dataset Card for "wikitext" The WikiText/);
    expect(lines[1]).toContain('**Rows:** `1M<n<10M`');
  });

  it('reads the no-break spaces of a description as spaces', async () => {
    const description = '\n\tTinkerBench &nbsp;&nbsp;\n&nbsp; Q&amp;A in 5&nbsp;GB';
    hub.answer(PATH, json([{ id: 'a/b', description }]));
    const { content, data } = await callList(searchDatasets);
    expect(data.datasets[0]?.description).toBe('TinkerBench Q&amp;A in 5 GB');
    expect(content.rows[0]?.prose).toEqual(['TinkerBench Q&amp;A in 5 GB']);
  });

  it('shows the same values on both surfaces for rows of every shape', async () => {
    hub.answer(PATH, json(datasetsPage));
    const { content, data } = await callList(searchDatasets);
    expect(data.datasets).toHaveLength(4);
    expect(content.rows).toEqual(data.datasets.map(shown));
  });

  it('shows 10 languages whole, with no count', async () => {
    const codes = Array.from({ length: 10 }, (_, index) => `x${index}`);
    hub.answer(PATH, json([{ id: 'a/b', tags: codes.map((code) => `language:${code}`) }]));
    const { content, data } = await callList(searchDatasets);
    expect(data.datasets[0]?.languages).toEqual(codes);
    expect(data.datasets[0]).not.toHaveProperty('languages_count');
    expect(content.rows[0]?.fields).toEqual({
      Tasks: 'none',
      License: 'not declared',
      Modalities: 'none',
      Formats: 'none',
      Languages: 'x0, x1, x2, x3, x4, x5, x6, x7, x8, x9',
    });
  });

  it('shows the first 10 of more languages with their number, from the cache too', async () => {
    const tags = (count: number) =>
      Array.from({ length: count }, (_, index) => `language:x${index}`);
    hub.answer(
      PATH,
      json([
        { id: 'a/more', tags: tags(11) },
        { id: 'a/most', tags: tags(1_813) },
      ]),
    );
    const { content, data } = await callList(searchDatasets);
    const first = ['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9'];
    expect(data.datasets).toMatchObject([
      { languages: first, languages_count: 11 },
      { languages: first, languages_count: 1_813 },
    ]);
    expect(content.rows.map(({ fields }) => fields['Languages in all'])).toEqual(['11', '1813']);
    expect(content.rows[1]?.fields.Languages).toBe('x0, x1, x2, x3, x4, x5, x6, x7, x8, x9');
    expect((await callList(searchDatasets)).data).toEqual(data);
    expect(hub.requests()).toHaveLength(1);
  });

  it('leaves out what the Hub leaves out, and reports a missing list as empty', async () => {
    hub.answer(PATH, json([{ id: 'example-org/bare' }]));
    const { content, data } = await callList(searchDatasets);
    expect(data.datasets).toStrictEqual([
      {
        repo_id: 'example-org/bare',
        tasks: [],
        licenses: [],
        modalities: [],
        formats: [],
        languages: [],
      },
    ]);
    expect(content.rows).toEqual([
      {
        title: 'example-org/bare',
        prose: [],
        fields: {
          Tasks: 'none',
          License: 'not declared',
          Modalities: 'none',
          Formats: 'none',
          Languages: 'none',
        },
      },
    ]);
  });

  it('carries text that looks like Markdown unchanged in every field', async () => {
    const collapsed = HOSTILE_TEXT.replace(/\s+/g, ' ');
    hub.answer(
      PATH,
      json([
        {
          id: HOSTILE_LINE,
          description: `\n\t# ${HOSTILE_TEXT}\r\n`,
          tags: [
            `task_categories:${HOSTILE_TEXT}`,
            `license:${HOSTILE_TEXT}`,
            `size_categories:${HOSTILE_TEXT}`,
            `modality:${HOSTILE_TEXT}`,
            `format:${HOSTILE_TEXT}`,
            `language:${HOSTILE_TEXT}`,
            ...Array.from({ length: 10 }, (_, index) => `language:x${index}`),
          ],
          gated: HOSTILE_TEXT,
          mainSize: 1,
          downloads: 0,
          downloadsAllTime: 2,
          likes: 3,
          trendingScore: 0.5,
          createdAt: HOSTILE_TEXT,
          lastModified: HOSTILE_TEXT,
        },
        datasetsPage[0],
      ]),
    );
    const { content, data } = await callList(searchDatasets);
    const [hostile] = data.datasets;
    expect(Object.keys(hostile ?? {}).sort()).toEqual(
      Object.keys(searchDatasets.output.shape.datasets.element.shape).sort(),
    );
    expect(hostile).toMatchObject({
      description: `# ${collapsed}`,
      tasks: [HOSTILE_TEXT],
      size_category: HOSTILE_TEXT,
      languages: [HOSTILE_TEXT, 'x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8'],
      languages_count: 11,
    });
    expect(content.rows).toEqual(data.datasets.map(shown));
  });
});

describe('pages', () => {
  it('gives a cursor on a full page that more rows follow', async () => {
    hub.answer(PATH, json(datasetsPage, { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchDatasets, { limit: 4 });
    expect(data.datasets).toHaveLength(4);
    expect(data.next_cursor).toMatch(/^[\w-]+$/);
    expect(data).not.toHaveProperty('notice');
  });

  it('gives none on a page shorter than its limit', async () => {
    hub.answer(PATH, json(datasetsPage));
    const { data } = await callList(searchDatasets, { limit: 5 });
    expect(data).not.toHaveProperty('next_cursor');
    expect(data).not.toHaveProperty('notice');
  });

  it('says that nothing matched on an empty first page', async () => {
    hub.answer(PATH, json([]));
    const { content, data } = await callList(searchDatasets);
    expect(data).toEqual({
      datasets: [],
      appliedSort: 'downloads',
      appliedFilters: [],
      notice: 'No datasets matched.',
    });
    expect(content.opening).toEqual({ 'Datasets on this page': '0' });
  });

  it('says that an empty later page follows the last one', async () => {
    hub.answer(PATH, json(datasetsPage, { nextCursor: HUB_TOKEN }), json([]));
    const args = { query: 'wiki', gated: false };
    const first = await callList(searchDatasets, args);
    const { data } = await callList(searchDatasets, { ...args, cursor: first.data.next_cursor });
    expect(data).toEqual({
      datasets: [],
      appliedSort: 'downloads',
      appliedFilters: ['query=wiki', 'gated=false'],
      notice: 'This page is empty: the previous page was the last.',
    });
  });

  it('says nothing about a page without rows that still has a next page', async () => {
    hub.answer(PATH, json([], { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchDatasets, { query: 'wiki' });
    expect(data.next_cursor).toBeDefined();
    expect(data).not.toHaveProperty('notice');
  });
});

describe('cursor', () => {
  const ARGS = { query: 'wiki', language: 'French', tags: ['medical'] };

  async function firstPage() {
    hub.answerTagLists('dataset', tagLists);
    hub.answer(PATH, json(datasetsPage, { nextCursor: HUB_TOKEN }));
    const { data } = await callList(searchDatasets, ARGS);
    return data.next_cursor;
  }

  it('repeats the request with the Hub token added', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json(datasetsPage.slice(0, 1)));
    const { data } = await callList(searchDatasets, { ...ARGS, cursor });
    const [first, second] = hub.requests();
    expect(second?.searchParams.get('cursor')).toBe(HUB_TOKEN);
    second?.searchParams.delete('cursor');
    expect([...(second?.searchParams ?? [])]).toEqual([...(first?.searchParams ?? [])]);
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('may change its limit, and the spelling of a filter', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, json([]));
    await callList(searchDatasets, { ...ARGS, language: 'fr', limit: 500, cursor });
    expect(hub.requests()[1]?.searchParams.get('limit')).toBe('500');
    expect(hub.requests()[1]?.searchParams.get('cursor')).toBe(HUB_TOKEN);
  });

  it.each([
    [{ query: 'squad' }],
    [{ author: 'Salesforce' }],
    [{ task: 'text-classification' }],
    [{ language: 'fra' }],
    [{ license: 'mit' }],
    [{ size_category: 'n<1K' }],
    [{ modality: 'text' }],
    [{ format: 'json' }],
    [{ arxiv_id: '1609.07843' }],
    [{ gated: true }],
    [{ tags: [] }],
    [{ sort: 'size' }],
  ])('is refused, without a search, once %j changes', async (change) => {
    const cursor = await firstPage();
    const failure = await failTool(searchDatasets, { ...ARGS, ...change, cursor });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toHaveLength(1);
  });

  it('is refused when it is not one this tool gave', async () => {
    const failure = await failTool(searchDatasets, { cursor: HUB_TOKEN });
    expectFailure(failure, refused('invalid_cursor'));
    expect(hub.requests()).toEqual([]);
  });

  it('is refused when the Hub refuses it', async () => {
    const cursor = await firstPage();
    hub.answer(PATH, new Response(errors.invalidSearchCursor.body, errors.invalidSearchCursor));
    const failure = await failTool(searchDatasets, { ...ARGS, cursor });
    expectFailure(failure, refused('invalid_cursor'));
  });
});

describe('limit', () => {
  it('is served at 1,000 when it is higher, and says so', async () => {
    hub.answer(PATH, json(datasetsPage));
    const { data } = await callList(searchDatasets, { limit: 1_001 });
    expect(hub.requests()[0]?.searchParams.get('limit')).toBe('1000');
    expect(data.notice).toBe('limit 1001 is above the 1000-row maximum, so 1000 was applied.');
  });

  it('is served as asked up to 1,000', async () => {
    hub.answer(PATH, json(datasetsPage));
    const { data } = await callList(searchDatasets, { limit: 1_000 });
    expect(hub.requests()[0]?.searchParams.get('limit')).toBe('1000');
    expect(data).not.toHaveProperty('notice');
  });

  it('is advertised and enforced in strict mode', async () => {
    expect(advertisedInput(strict.searchDatasets).properties.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 1_000,
      default: 10,
    });
    const failure = await failTool(strict.searchDatasets, { limit: 1_001 });
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain('limit');
    expect(hub.requests()).toEqual([]);

    hub.answer(PATH, json(datasetsPage));
    const { data } = await callList(strict.searchDatasets, { limit: 1_000 });
    expect(data).not.toHaveProperty('notice');
  });
});

describe('notice', () => {
  it.each(['HuggingFaceFW/fineweb', 'hf.co/datasets/a/b'])(
    'refuses malformed author %j before any request',
    async (author) => {
      expectFailure(
        await failTool(searchDatasets, { author, format: 'csv' }),
        refused('invalid_author'),
      );
      expect(hub.requests()).toEqual([]);
      expect(hub.tagListRequests()).toEqual([]);
    },
  );

  it.each([
    ['task', 'task_categories:'],
    ['language', 'language:'],
    ['license', 'license:'],
    ['modality', '“ modality: ”'],
    ['format', 'format:'],
    ['format', 'format:""'],
  ])('refuses an empty %s filter', async (kind, value) => {
    hub.answerTagLists('dataset', { ...tagLists, format: 404 });
    expectFailure(await failTool(searchDatasets, { [kind]: value }), {
      ...refused('invalid_filter'),
      recovery: `Pass a value for ${kind} or omit it. Check hfhub_lookup_vocabulary (repo_type: dataset, kind: ${kind}) for values.`,
    });
    expect(hub.requests()).toEqual([]);
  });

  it('binds the cursor to the normalized profile and query', async () => {
    hub.answer(PATH, json([{ id: 'a/b' }], { nextCursor: HUB_TOKEN }), json([]));
    const first = await callList(searchDatasets, {
      author: '“https://hf.co/A–b/?q=1#x”',
      query: '“fíne–web”',
    });
    expect(first.data.appliedFilters).toEqual(['query=fine-web', 'author=A-b']);
    expect(filtersOf(hub.requests()[0])).toEqual(['author=A-b', 'search=fine-web']);
    const second = await callList(searchDatasets, {
      author: 'A-b/',
      query: 'fi\u0301ne-web',
      cursor: first.data.next_cursor,
    });
    expect(second.data.notice).toBe('This page is empty: the previous page was the last.');
  });

  it.each([
    [
      { task: 'classification' },
      'No datasets matched. "classification" is not in the Hub\'s task list, which has text-classification, token-classification. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: task).',
    ],
    [
      { language: 'Klingon' },
      'No datasets matched. "Klingon" is not in the Hub\'s language list. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: language).',
    ],
    [
      { license: 'gpl' },
      'No datasets matched. "gpl" is not in the Hub\'s license list. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: license).',
    ],
    [
      { modality: 'modality:smell' },
      'No datasets matched. "smell" is not in the Hub\'s modality list, which has 3d, text, timeseries.',
    ],
    [
      { format: 'xlsx' },
      'No datasets matched. "xlsx" is not in the Hub\'s format list, which has json, parquet, agent-traces.',
    ],
    [
      { query: 'questions about physics' },
      'No datasets matched. query matches words in repository IDs, not card text; try fewer words.',
    ],
    [
      { size_category: 'n>1T', gated: true },
      'No datasets matched. Filters combine with AND; drop one and search again.',
    ],
    [{ size_category: 'n>1T' }, 'No datasets matched.'],
  ])('explains why %j matched nothing', async (args, notice) => {
    expect((await matchNothing(args)).notice).toBe(notice);
  });

  it('names every loaded modality and format value on empty searches without extra requests', async () => {
    hub.answerTagLists('dataset', {
      modality: [
        { id: 'modality:3d', label: '3D', type: 'modality' },
        { id: 'modality:audio', label: 'Audio', type: 'modality' },
        { id: 'modality:document', label: 'Document', type: 'modality' },
        { id: 'modality:geospatial', label: 'Geospatial', type: 'modality' },
        { id: 'modality:image', label: 'Image', type: 'modality' },
        { id: 'modality:tabular', label: 'Tabular', type: 'modality' },
        { id: 'modality:text', label: 'Text', type: 'modality' },
        { id: 'modality:timeseries', label: 'Time-series', type: 'modality' },
        { id: 'modality:video', label: 'Video', type: 'modality' },
      ],
      format: [
        { id: 'format:json', label: 'json', type: 'format' },
        { id: 'format:csv', label: 'csv', type: 'format' },
        { id: 'format:parquet', label: 'parquet', type: 'format' },
        { id: 'format:optimized-parquet', label: 'optimized-parquet', type: 'format' },
        { id: 'format:agent-traces', label: 'Traces', type: 'format' },
        { id: 'format:imagefolder', label: 'imagefolder', type: 'format' },
        { id: 'format:audiofolder', label: 'soundfolder', type: 'format' },
        { id: 'format:webdataset', label: 'webdataset', type: 'format' },
        { id: 'format:text', label: 'text', type: 'format' },
        { id: 'format:arrow', label: 'arrow', type: 'format' },
      ],
    });
    hub.answer(PATH, json([]), json([]), json([]), json(datasetsPage));
    const modalities = await callList(searchDatasets, { modality: 'images' });
    expect(modalities.data.notice).toBe(
      'No datasets matched. "images" is not in the Hub\'s modality list, which has 3d, audio, document, geospatial, image, tabular, text, timeseries, video.',
    );
    const formats = await callList(searchDatasets, { format: 'JSONL' });
    expect(formats.data.notice).toBe(
      'No datasets matched. "JSONL" is not in the Hub\'s format list, which has json, csv, parquet, optimized-parquet, agent-traces, imagefolder, audiofolder, webdataset, text, arrow.',
    );
    const partial = await callList(searchDatasets, { format: 'parq' });
    expect(partial.data.notice).toBe(
      'No datasets matched. "parq" is not in the Hub\'s format list, which has json, csv, parquet, optimized-parquet, agent-traces, imagefolder, audiofolder, webdataset, text, arrow.',
    );
    const matched = await callList(searchDatasets, { format: 'lance' });
    expect(matched.data.datasets).toHaveLength(4);
    expect(matched.data).not.toHaveProperty('notice');
    expect(hub.tagListRequests()).toEqual(['modality', 'format']);
    expect(hub.requests()).toHaveLength(4);
  });

  it('falls back to suggestions and lookup when modality is empty or format exceeds 25 entries', async () => {
    hub.answerTagLists('dataset', {
      modality: [],
      format: Array.from({ length: 26 }, (_, index) => ({
        id: `format:fmt-${index}`,
        label: `fmt-${index}`,
        type: 'format',
      })),
    });
    hub.answer(PATH, json([]), json([]));
    const emptyList = await callList(searchDatasets, { modality: 'images' });
    expect(emptyList.data.notice).toBe(
      'No datasets matched. "images" is not in the Hub\'s modality list. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: modality).',
    );
    const largeList = await callList(searchDatasets, { format: 'fmt' });
    expect(largeList.data.notice).toBe(
      'No datasets matched. "fmt" is not in the Hub\'s format list, which has fmt-0, fmt-1, fmt-2. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: format).',
    );
  });

  it('checks the account after removing a trailing slash', async () => {
    hub.answer('/api/organizations/Salesforce/overview', json({ name: 'Salesforce' }));
    const data = await matchNothing({ author: 'Salesforce/' });
    expect(data.notice).toBe(
      'No datasets matched. author is spelled correctly: the Hub has an account named Salesforce.',
    );
    expect(data.appliedFilters).toEqual(['author=Salesforce']);
  });

  it('says when an author has no public datasets for exact and re-cased names', async () => {
    hub.answer(
      '/api/organizations/THUDM/overview',
      json({ name: 'THUDM', numModels: 0, numDatasets: 0, numSpaces: 1 }),
    );
    expect((await matchNothing({ author: 'THUDM' })).notice).toBe(
      'No datasets matched. The Hub has an account named THUDM, and it has no public datasets. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.',
    );
    expect((await matchNothing({ author: 'thudm' })).notice).toBe(
      "No datasets matched. The Hub's current name for this account is THUDM, and it has no public datasets. If they moved, call hfhub_get_repo with an ID you know under the old name: it gives the current one.",
    );
    expect(hub.requests().filter(({ pathname }) => pathname.includes('/overview'))).toHaveLength(1);
  });

  it('names the account that differs from author in case, and keeps the filter as it was sent', async () => {
    hub.answer('/api/organizations/salesforce/overview', json({ name: 'Salesforce' }));
    const data = await matchNothing({ author: 'salesforce' });
    expect(data.notice).toBe(
      "No datasets matched. The Hub's current name for this account is Salesforce; search again with author set to it.",
    );
    expect(data.appliedFilters).toEqual(['author=salesforce']);
  });

  it('says how a language name was read, with rows or without', async () => {
    hub.answerTagLists('dataset', {
      language: [...tagLists.language, { id: 'language:frm', label: 'French', type: 'language' }],
    });
    hub.answer(PATH, json(datasetsPage), json([]));
    const matched = await callList(searchDatasets, { language: 'French' });
    expect(matched.data.notice).toBe('Language "French" was read as fr; fra, frm are also in use.');
    const empty = await callList(searchDatasets, { language: 'Japanese' });
    expect(empty.data.notice).toBe(
      'Language "Japanese" was read as ja; jpn is also in use. No datasets matched.',
    );
  });

  it.each([
    ['fr', 'Language fr is also tagged fra, so search that code too for a complete list.'],
    ['fra', 'Language fra is also tagged fr, so search that code too for a complete list.'],
    [
      'jp',
      'The Hub lists jp without a language name, so authors may use another code. Look the language up by its English name with hfhub_lookup_vocabulary (repo_type: dataset, kind: language).',
    ],
    [
      'pt-BR',
      '"pt-BR" is not in the Hub\'s language list, which has pt, so these rows are only repositories tagged with exactly that text. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: language).',
    ],
  ])('says that the rows of language %s can be a part of the answer', async (language, text) => {
    hub.answerTagLists('dataset', {
      language: [
        ...tagLists.language,
        { id: 'language:jp', label: 'jp', type: 'language' },
        { id: 'language:pt', label: 'Portuguese', type: 'language' },
      ],
    });
    hub.answer(PATH, json(datasetsPage));
    const { data } = await callList(searchDatasets, { language });
    expect(data.notice).toBe(text);
    expect(data.appliedFilters).toEqual([`language=${language}`]);
  });

  it.each([{ task: 'other' }, { license: 'unknown' }, { modality: 'smell' }, { format: 'xlsx' }])(
    'says nothing when the unlisted %j has rows, which are what was asked for',
    async (args) => {
      hub.answerTagLists('dataset', tagLists);
      hub.answer(PATH, json(datasetsPage));
      const { data } = await callList(searchDatasets, args);
      expect(data.datasets).toHaveLength(4);
      expect(data).not.toHaveProperty('notice');
    },
  );

  it('joins every fragment in order', async () => {
    hub.answerTagLists('dataset', { ...tagLists, modality: 404 });
    hub.answer(PATH, json([]));
    hub.answer('/api/organizations/a/overview', new Response('', { status: 403 }));
    const { data } = await callList(searchDatasets, {
      query: 'q',
      author: 'a',
      task: 'nap',
      language: 'English',
      modality: 'smell',
      format: 'xlsx',
      limit: 2_000,
    });
    expect(data.notice).toBe(
      [
        'limit 2000 is above the 1000-row maximum, so 1000 was applied.',
        'Language "English" was read as en; eng is also in use.',
        'No datasets matched.',
        '"nap" is not in the Hub\'s task list. Look it up with hfhub_lookup_vocabulary (repo_type: dataset, kind: task).',
        '"xlsx" is not in the Hub\'s format list, which has json, parquet, agent-traces.',
        'The Hub\'s modality list could not be loaded, so "smell" was sent unchecked.',
        'author must match the namespace exactly, including case.',
        'query matches words in repository IDs, not card text; try fewer words.',
        'Filters combine with AND; drop one and search again.',
      ].join(' '),
    );
  });

  it('escapes caller text, which the filters show exactly', async () => {
    const data = await matchNothing({ format: HOSTILE_LINE });
    expect(data.appliedFilters).toEqual([`format=${HOSTILE_LINE}`]);
    expect(data.notice).toContain('"\\`a\\` \\`\\`b\\`\\` \\[c\\](https://example.com)');
  });
});

describe('failures', () => {
  it.each([
    { query: '...' },
    { query: '""' },
    { query: '_', author: 'Salesforce', language: 'en' },
    { query: '\u0301', language: 'ja' },
    { query: '???', cursor: 'garbage', arxiv_id: 'wikitext' },
  ])('gives invalid_query for %j, without a request', async (args) => {
    expectFailure(await failTool(searchDatasets, args), refused('invalid_query'));
    expect(hub.requests()).toEqual([]);
  });

  it.each(['squad -', 'C++'])('searches for %j, which has a letter', async (query) => {
    const { data, sent } = await searchFor({ query });
    expect(sent).toEqual([`search=${query}`]);
    expect(data.appliedFilters).toEqual([`query=${query}`]);
  });

  it.each(['1609.078', 'cs/0112017', 'https://example.com/abs/1609.07843', 'wikitext'])(
    'gives invalid_arxiv_id for %s, without a request',
    async (arxivId) => {
      const failure = await failTool(searchDatasets, { arxiv_id: arxivId });
      expectFailure(failure, refused('invalid_arxiv_id'));
      expect(hub.requests()).toEqual([]);
    },
  );

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(PATH, quotaSpent(42));
    const failure = await failTool(searchDatasets);
    expectFailure(failure, {
      code: JsonRpcErrorCode.RateLimited,
      reason: 'rate_limited',
      recovery: RECOVERY.rate_limited,
    });
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 42 });
    expect(failure.text).toContain('retry after 42');
  });
});
