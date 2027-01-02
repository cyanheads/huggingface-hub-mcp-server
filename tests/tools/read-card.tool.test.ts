/**
 * @fileoverview Tests for hfhub_read_card, run from arguments to both result surfaces against a scripted Hub.
 * @module tests/tools/read-card.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import errors from '../fixtures/huggingface-hub/errors.json' with { type: 'json' };
import { readCard as readFixture } from '../fixtures/huggingface-hub/read-card.js';
import successHeaders from '../fixtures/huggingface-hub/success-headers.json' with { type: 'json' };
import {
  advertisedInput,
  callTool,
  type Data,
  expectFailure,
  failTool,
  HOSTILE_LINE,
  HOSTILE_TEXT,
  quotaSpent,
  readMarkdown,
  type ShownFields,
  shownAs,
  useHub,
} from '../helpers/tool-harness.js';

const ARGS = { repo_type: 'model', repo_id: 'example-org/example-model' };
const PATH = '/example-org/example-model/raw/main/README.md';
const RESOLVE_PATH = '/example-org/example-model/resolve/main/README.md';
/** The commit the recorded headers of a file name. */
const COMMIT = '41f01f3fe87f28c78e2fbf8b568835947dd65ed9';

const hub = useHub();
const { readCard } = await hub.load(
  () => import('@/mcp-server/tools/definitions/read-card.tool.js'),
);
const { readFile } = await hub.load(
  () => import('@/mcp-server/tools/definitions/read-file.tool.js'),
);

/** Recovery texts, word for word from docs/design.md. */
const RECOVERY = {
  invalid_repo_id:
    'Pass repo_id as namespace/name, exactly as hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces returns it, with the matching repo_type.',
  repo_not_found:
    'Check repo_type and the spelling, or find the repository with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces. Private repositories are never returned.',
  repo_disabled:
    'Hugging Face has disabled this repository. Choose another with hfhub_search_models, hfhub_search_datasets, or hfhub_search_spaces.',
  invalid_revision:
    'Pass a branch or tag name from hfhub_list_refs, or the commit hash hfhub_get_repo returns, as revision.',
  revision_not_found:
    "List this repository's branches and tags with hfhub_list_refs, then call hfhub_read_card again with one of them as revision. A gated repository refuses that list, so for one take the commit from hfhub_get_repo.",
  not_text:
    'This README holds no readable text. Use hfhub_get_repo for the tags and metadata, or hfhub_list_files for the other files.',
  file_too_large:
    'This README is over 16 MiB. Use hfhub_get_repo for the tags and metadata, or hfhub_list_files for its size and download_base_url.',
  unknown_section:
    'Call hfhub_read_card without sections to get the current outline, then pass numbers from it.',
  rate_limited:
    'Wait the number of seconds in retryAfter, then call hfhub_read_card again with the same arguments.',
} as const;

const failureOf = (
  reason: keyof typeof RECOVERY,
  code: number = JsonRpcErrorCode.ValidationError,
) => ({ code, reason, recovery: RECOVERY[reason] });

/** A README as the Hub sends one, with the commit in its headers. */
const file = (body: string | Uint8Array<ArrayBuffer>) => new Response(body, successHeaders.file);
const recorded = (
  name: 'entryNotFoundFile' | 'gatedFile' | 'repoNotFound' | 'revisionNotFoundFile',
) => new Response(errors[name].body, errors[name]);
const movedTo = (location: string) => new Response(null, { status: 307, headers: { location } });

const LABELS = {
  index: 'Section',
  kind: 'Kind',
  heading: 'Heading',
  level: 'Level',
  offset: 'Offset',
  chars: 'Characters',
};
const LEAD = "Card text written by the repository's authors, shown as data:";

interface ShownCard {
  notice?: string;
  opening: ShownFields;
  sections: { fields: ShownFields; text?: string }[];
}

/** Reads the `content[]` of a card, and checks that no section comes before the line that calls the text data. */
function readContent([result = '', trailer = '']: readonly string[]): ShownCard {
  const [opening, lead, ...lines] = readMarkdown(result);
  const card: ShownCard = { opening: opening?.fields ?? {}, sections: [] };
  if (lead) expect(lead).toMatchObject({ kind: 'text', text: LEAD, fields: {} });
  for (const { fields, kind, text } of lines) {
    const section = card.sections.at(-1);
    if (kind !== 'fence') card.sections.push({ fields });
    else if (section && section.text === undefined) section.text = text;
    else throw new Error(`A block in content[] belongs to no section: ${text}`);
  }
  const quoted = trailer.match(/^> .*$/gm);
  if (quoted) card.notice = quoted.map((line) => line.slice(2)).join('\n');
  return card;
}

/** Reads a card, and checks that both surfaces hold the same sections and the same notice. */
async function read(args: Record<string, unknown> = ARGS) {
  const { blocks, data } = await callTool(readCard, args);
  const content = readContent(blocks);
  expect(content.notice).toBe(data.notice);
  expect(content.sections).toEqual(
    data.sections.map(({ text, ...fields }) => ({
      fields: shownAs(fields, LABELS),
      ...(text !== undefined && { text }),
    })),
  );
  return { blocks, content, data };
}

/** Reads one README, given its text, with the default arguments and any others. */
async function readText(body: string, args: Record<string, unknown> = {}) {
  hub.answer(PATH, file(body));
  return await read({ ...ARGS, ...args });
}

const joined = ({ sections }: { sections: { text?: string | undefined }[] }) =>
  sections.map(({ text }) => text).join('');

const paths = () => hub.requests().map(({ pathname }) => pathname);

const SMALL_CARD = '---\nlicense: mit\n---\n\n# Title\n\nIntro.\n\n## Use\n\nRun it.\n';

afterEach(() => {
  vi.useRealTimers();
});

describe('definition', () => {
  it('has the name, title, description, and hints of the design', () => {
    expect(readCard).toMatchObject({
      name: 'hfhub_read_card',
      title: 'Read repository card',
      description:
        "Read the README of a public model, dataset, or Space on the Hugging Face Hub: intended use, limitations, training and evaluation details, and the metadata block at its top. A short card comes back whole. A longer one comes back as an outline of numbered sections; call again with sections set to the numbers you need. A section can itself be very large: its offset lets hfhub_read_file read it in parts. Pass the returned commit as revision so the numbers and offsets keep their meaning. Works on gated repositories. For any other file, use hfhub_read_file. The text is written by the repository's authors.",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('declares each reason of the design, and no other', () => {
    expect(
      Object.fromEntries(readCard.errors?.map((entry) => [entry.reason, entry.recovery]) ?? []),
    ).toEqual(RECOVERY);
  });

  it('advertises its inputs, and no maximum on a section number', () => {
    const { properties, ...root } = advertisedInput(readCard);
    expect(root).toEqual({
      $schema: expect.any(String),
      type: 'object',
      required: ['repo_type', 'repo_id'],
      additionalProperties: false,
    });
    const text = { type: 'string' };
    const described = (schema: object) => ({ ...schema, description: expect.stringMatching(/\S/) });
    expect(properties).toEqual({
      repo_type: described({ ...text, enum: ['model', 'dataset', 'space'] }),
      repo_id: described(text),
      revision: described({ ...text, default: 'main' }),
      sections: described({
        type: 'array',
        items: { type: 'integer', minimum: 0 },
      }),
    });
  });
});

describe('repository and revision', () => {
  it.each([
    ['model', '/example-org/example/raw/main/README.md'],
    ['dataset', '/datasets/example-org/example/raw/main/README.md'],
    ['space', '/spaces/example-org/example/raw/main/README.md'],
  ])('reads the README of a %s with one request', async (repo_type, path) => {
    hub.answer(path, file(SMALL_CARD));
    const { content, data } = await read({ repo_type, repo_id: 'example-org/example' });
    expect(hub.requests().map(({ href }) => href)).toEqual([`https://huggingface.co${path}`]);
    expect(data).toMatchObject({
      repo_type,
      repo_id: 'example-org/example',
      revision: 'main',
      card_found: true,
      commit: COMMIT,
      card_bytes: SMALL_CARD.length,
    });
    expect(data).not.toHaveProperty('requested_id');
    expect(content.opening).toEqual({
      Type: repo_type,
      Repository: 'example-org/example',
      Revision: 'main',
      Commit: COMMIT,
      'Card found': 'true',
      Size: `${SMALL_CARD.length} bytes`,
    });
  });

  it.each([
    ['v1.0', 'v1.0'],
    [' refs/pr/1 ', 'refs%2Fpr%2F1'],
    ['refs/convert/parquet', 'refs%2Fconvert%2Fparquet'],
    [COMMIT, COMMIT],
    ['', 'main'],
  ])('reads the revision %j as one segment of the address', async (revision, segment) => {
    hub.answer(`/example-org/example-model/raw/${segment}/README.md`, file(SMALL_CARD));
    const { content, data } = await read({ ...ARGS, revision });
    expect(data.revision).toBe(decodeURIComponent(segment));
    expect(content.opening.Revision).toBe(data.revision);
  });

  it.each([
    [{ repo_type: 'Spaces', repo_id: 'spaces/example-user/demo' }],
    [{ repo_type: 'space', repo_id: 'https://hf.co/spaces/example-user/demo/' }],
    [{ repo_type: 'space', repo_id: 'huggingface.co/spaces/example-user/demo' }],
  ])('takes another spelling of the address: %j', async (args) => {
    hub.answer('/spaces/example-user/demo/raw/main/README.md', file(SMALL_CARD));
    const { data } = await read(args);
    expect(data).toMatchObject({ repo_type: 'space', repo_id: 'example-user/demo' });
  });

  it.each([
    ['model', 'gpt2', 'openai-community/gpt2', ''],
    ['dataset', 'Example-Org/Example-Data', 'example-org/example-data', '/datasets'],
    ['space', 'example-user/old-demo', 'example-user/speech-demo', '/spaces'],
  ])(
    'gives the current ID of a %s asked for as %s',
    async (repo_type, requested_id, repo_id, prefix) => {
      const current = `${prefix}/${repo_id}/raw/main/README.md`;
      hub.answer(`${prefix}/${requested_id}/raw/main/README.md`, movedTo(current));
      hub.answer(current, file(SMALL_CARD));
      const { content, data } = await read({ repo_type, repo_id: requested_id });
      expect(data).toMatchObject({ repo_type, repo_id, requested_id });
      expect(content.opening).toMatchObject({
        Repository: repo_id,
        'Requested as': requested_id,
      });
    },
  );
});

describe('a card of at most 24,000 bytes', () => {
  it('comes back whole, with every section on both surfaces', async () => {
    hub.answer(PATH, file(SMALL_CARD));
    const { blocks, data } = await read();
    expect(data).toStrictEqual({
      ...ARGS,
      revision: 'main',
      card_found: true,
      commit: COMMIT,
      card_bytes: 55,
      sections: [
        { index: 0, kind: 'metadata', offset: 0, chars: 21, text: '---\nlicense: mit\n---\n' },
        {
          index: 1,
          kind: 'text',
          heading: 'Title',
          level: 1,
          offset: 21,
          chars: 18,
          text: '\n# Title\n\nIntro.\n\n',
        },
        {
          index: 2,
          kind: 'text',
          heading: 'Use',
          level: 2,
          offset: 39,
          chars: 16,
          text: '## Use\n\nRun it.\n',
        },
      ],
    });
    expect(blocks).toEqual([
      [
        `**Type:** model | **Repository:** example-org/example-model | **Revision:** \`main\` | **Commit:** \`${COMMIT}\` | **Card found:** true | **Size:** 55 bytes`,
        '',
        LEAD,
        '',
        '**Section:** 0 | **Kind:** metadata | **Offset:** 0 | **Characters:** 21',
        '```yaml',
        '---',
        'license: mit',
        '---',
        '',
        '```',
        '',
        '**Section:** 1 | **Kind:** text | **Heading:** Title | **Level:** 1 | **Offset:** 21 | **Characters:** 18',
        '```markdown',
        '',
        '# Title',
        '',
        'Intro.',
        '',
        '',
        '```',
        '',
        '**Section:** 2 | **Kind:** text | **Heading:** Use | **Level:** 2 | **Offset:** 39 | **Characters:** 16',
        '```markdown',
        '## Use',
        '',
        'Run it.',
        '',
        '```',
      ].join('\n'),
    ]);
  });

  it('comes back whole as recorded, its text without a heading in a section of its own', async () => {
    const card = readFixture('short');
    const { data } = await readText(card);
    expect(data.sections.map(({ text: _, chars: __, ...section }) => section)).toEqual([
      { index: 0, kind: 'metadata', offset: 0 },
      { index: 1, kind: 'text', offset: 128 },
    ]);
    expect(joined(data)).toBe(card);
    expect(data).not.toHaveProperty('notice');
  });

  it('can be exactly that long', async () => {
    const card = '# A\n'.padEnd(24_000, 'x');
    const { data } = await readText(card);
    expect(data.card_bytes).toBe(24_000);
    expect(joined(data)).toBe(card);
    expect(data).not.toHaveProperty('notice');
  });
});

describe('a longer card', () => {
  const outlineNotice = (bytes: number) =>
    `This card is ${bytes} bytes, so only its outline is returned. Call hfhub_read_card again with revision set to ${COMMIT} and sections set to the numbers you need.`;
  const partsNotice = (which: string, one: string) =>
    `${which} over 24000 characters. To read ${one} in parts, call hfhub_read_file with the same repository, path README.md, revision set to ${COMMIT}, and offset set to the section's offset, then to each next_offset. The section ends at its offset plus chars, so for the last part set max_chars to what is left of it.`;

  const OUTLINE = [
    { index: 0, kind: 'metadata' },
    { index: 1, kind: 'text', level: 1, heading: 'Whisper' },
    { index: 2, kind: 'text', level: 2, heading: 'Usage' },
    { index: 3, kind: 'text', level: 2, heading: 'Additional Speed & Memory Improvements' },
    { index: 4, kind: 'text', level: 3, heading: 'Chunked Long-Form' },
    { index: 5, kind: 'text', level: 4, heading: 'Torch compile' },
    { index: 6, kind: 'text', level: 4, heading: 'Flash Attention 2' },
    { index: 7, kind: 'text', level: 4, heading: 'Torch Scale-Product-Attention (SDPA)' },
    { index: 8, kind: 'text', level: 2, heading: 'Model details' },
    { index: 9, kind: 'text', level: 2, heading: 'Fine-Tuning' },
    { index: 10, kind: 'text', level: 3, heading: 'Evaluated Use' },
    { index: 11, kind: 'text', level: 2, heading: 'Training Data' },
    { index: 12, kind: 'text', level: 2, heading: 'Performance and Limitations' },
    { index: 13, kind: 'text', level: 3, heading: 'Evaluation by language' },
    { index: 14, kind: 'text', level: 2, heading: 'Broader Implications' },
    { index: 15, kind: 'text', level: 3, heading: 'BibTeX entry and citation info' },
  ];

  it('comes back as an outline, with a notice that says how to read on', async () => {
    const card = readFixture('long');
    const { data } = await readText(card);
    expect(data).toMatchObject({
      card_found: true,
      commit: COMMIT,
      card_bytes: 25_360,
      notice: outlineNotice(25_360),
    });
    expect(data.sections.map(({ chars: _, offset: __, ...section }) => section)).toStrictEqual(
      OUTLINE,
    );
    let end = 0;
    for (const { chars, heading, level = 0, offset } of data.sections) {
      expect(offset).toBe(end);
      if (heading) expect(card.slice(offset)).toMatch(new RegExp(`^\\s*#{${level}} `));
      end += chars;
    }
    expect(end).toBe(card.length);
  });

  it('gives back the whole card when every section of the outline is asked for', async () => {
    const card = readFixture('long');
    const outline = await readText(card);
    hub.answer(`/example-org/example-model/raw/${COMMIT}/README.md`, file(card));
    const { data } = await read({
      ...ARGS,
      revision: outline.data.commit,
      sections: outline.data.sections.map(({ index }) => index),
    });
    expect(joined(data)).toBe(card);
    expect(data.sections.map(({ text: _, ...section }) => section)).toEqual(outline.data.sections);
    expect(data).toMatchObject({ revision: COMMIT, card_bytes: 25_360 });
    expect(data).not.toHaveProperty('notice');
  });

  it('starts at 24,001 bytes', async () => {
    const { data } = await readText('# A\n'.padEnd(24_001, 'x'));
    expect(data.sections).toStrictEqual([
      { index: 1, kind: 'text', heading: 'A', level: 1, offset: 0, chars: 24_001 },
    ]);
    expect(data.notice).toBe(`${outlineNotice(24_001)} ${partsNotice('Section 1 is', 'it')}`);
  });

  it('is measured in bytes, not characters', async () => {
    const { data } = await readText('é'.repeat(12_001));
    expect(data).toMatchObject({ card_bytes: 24_002, notice: outlineNotice(24_002) });
    expect(data.sections).toStrictEqual([{ index: 1, kind: 'text', offset: 0, chars: 12_001 }]);
  });

  it('gives a chosen section whole, however long it is', async () => {
    const long = `# Long\n${'x'.repeat(60_000)}\n`;
    const { data } = await readText(`Intro.\n${long}# End\n`, { sections: [2] });
    expect(data.sections).toEqual([
      {
        index: 2,
        kind: 'text',
        heading: 'Long',
        level: 1,
        offset: 7,
        chars: long.length,
        text: long,
      },
    ]);
    expect(data).not.toHaveProperty('notice');
  });

  /** A section of exactly this many characters. */
  const sized = (heading: string, chars: number) => `${`# ${heading}\n`.padEnd(chars - 1, 'x')}\n`;
  const METADATA = `---\n${'x'.repeat(24_000)}: 1\n---\n`;

  it.each([
    ['one', [sized('A', 24_000), sized('B', 24_001)], 'Section 2 is', 'it'],
    ['the metadata block', [METADATA, sized('A', 9)], 'Section 0 is', 'it'],
    ['two', [METADATA, sized('A', 9), sized('B', 24_001)], 'Sections 0 and 2 are', 'one'],
    ['three', [1, 2, 3].map(() => sized('A', 30_000)), 'Sections 1, 2, and 3 are', 'one'],
  ])('names the sections of more than 24,000 characters: %s', async (_case, parts, which, one) => {
    const card = parts.join('');
    const { data } = await readText(card);
    expect(data.notice).toBe(`${outlineNotice(card.length)} ${partsNotice(which, one)}`);
  });

  /** Reads one section with hfhub_read_file as the notice says, and gives its parts. */
  async function followNotice(
    { chars, offset }: { chars: number; offset: number },
    notice = '',
  ): Promise<string[]> {
    const [, path, revision] = /path (\S+), revision set to (\w+), and offset/.exec(notice) ?? [];
    const end = offset + chars;
    const parts: string[] = [];
    let start: number | undefined = offset;
    while (start !== undefined && start < end) {
      const left: number = end - start;
      const part: { data: Data<typeof readFile> } = await callTool(readFile, {
        ...ARGS,
        path,
        revision,
        offset: start,
        ...(left < 24_000 && { max_chars: left }),
      });
      parts.push(part.data.text);
      start = part.data.next_offset;
    }
    return parts;
  }

  const EMOJI = String.fromCodePoint(0x1f917);
  const MIDDLE = `# Long\n${EMOJI.repeat(30_000)}\n`;
  const PINNED = `/example-org/example-model/raw/${COMMIT}/README.md`;

  it.each([
    ['first', [METADATA, '# A\n'], 0, 2],
    // Characters outside the BMP take two units, and a part never ends inside one.
    ['in the middle', ['Intro.\n', MIDDLE, '# End\nBye.\n'], 1, 3],
    ['last', ['Intro.\n', MIDDLE], 1, 3],
    ['one character over', ['Intro.\n', sized('A', 24_001), '# End\n'], 1, 2],
  ])(
    'gives a section that comes %s in parts to who follows the notice',
    async (_case, texts, at, count) => {
      const card = texts.join('');
      const { data } = await readText(card);
      const section = data.sections[at];
      if (!section) throw new Error('The section is missing from the outline.');
      hub.answer(PINNED, file(card));
      const parts = await followNotice(section, data.notice);
      expect(parts).toHaveLength(count);
      expect(parts.join('')).toBe(texts[at]);
    },
  );

  it('gives a section of a gated repository in parts to who follows the notice', async () => {
    const card = `${METADATA}# Model\n`;
    hub.answer(PATH, recorded('gatedFile'));
    hub.answer(RESOLVE_PATH, file(card));
    const { data } = await read();
    const [section] = data.sections;
    if (!section) throw new Error('The outline is empty.');
    hub.answer(PINNED, recorded('gatedFile'));
    hub.answer(PINNED.replaceAll('/raw/', '/resolve/'), file(card));
    expect((await followNotice(section, data.notice)).join('')).toBe(METADATA);
  });
});

describe('sections', () => {
  const CARD = '---\na: 1\n---\nIntro.\n# One\n## Two\n### Three\n';

  it.each([100, 101, 401])('reads %i repeated indices once in document order', async (count) => {
    const { data } = await readText(CARD, { sections: [...Array(count - 1).fill(4), '0'] });
    expect(data.sections.map(({ index }) => index)).toEqual([0, 4]);
    expect(paths()).toEqual([PATH]);
  });

  it('returns a long selection in document order on both surfaces', async () => {
    const numbers = Array.from({ length: 250 }, (_, index) => index + 1);
    const body = numbers.map((n) => `# Heading ${n}\n${'x'.repeat(100)}\n`).join('');
    const { data } = await readText(body, { sections: numbers.toReversed() });
    expect(data.sections.map(({ index }) => index)).toEqual(numbers);
    expect(joined(data)).toBe(body);
    expect(paths()).toEqual([PATH]);
  });

  it.each([
    ['one number', [2], [2]],
    ['numbers out of order and repeated', [4, 0, 2, 4, 0], [0, 2, 4]],
    ['a lone number', 3, [3]],
    ['a lone zero', 0, [0]],
    ['a number as text', '1', [1]],
    ['numbers as text', ['1', ' 3 '], [1, 3]],
    ['a list as text', '[3, 1]', [1, 3]],
    ['a list with a blank', ['', 2], [2]],
    ['all of them when it is blank', '', [0, 1, 2, 3, 4]],
  ])('takes %s', async (_case, sections, indexes) => {
    const { data } = await readText(CARD, { sections });
    expect(data.sections.map(({ index }) => index)).toEqual(indexes);
    expect(data.sections.every(({ text }) => text !== undefined)).toBe(true);
  });

  it.each([
    ['past the end', CARD, [5], '5', /\b0\D+4\b/],
    ['after many valid indices', CARD, [...Array(101).fill(0), 5], '5', /\b0\D+4\b/],
    ['past the end, among known ones', CARD, [1, 99, 7], '99, 7', /\b0\D+4\b/],
    ['0 on a card without metadata', '# One\n# Two\n', [0], '0', /\b1\D+2\b/],
    ['1 on a card that is only metadata', '---\na: 1\n---\n', [1], '1', /\b0\D+0\b/],
  ])(
    'gives unknown_section with the valid range for a number %s',
    async (_case, card, sections, unknown, range) => {
      hub.answer(PATH, file(card));
      const failure = await failTool(readCard, { ...ARGS, sections });
      expectFailure(failure, failureOf('unknown_section'));
      expect(failure.message).toContain(unknown);
      expect(failure.message).toMatch(range);
      expect(failure.text).toMatch(range);
    },
  );

  it.each([[[-1]], [[1.5]], [['intro']], ['Limitations'], [[...Array(101).fill(0), -1]]])(
    'refuses %j without a request',
    async (sections) => {
      const failure = await failTool(readCard, { ...ARGS, sections });
      expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(failure.text).toContain('sections');
      expect(hub.requests()).toEqual([]);
    },
  );
});

describe('a README that is not there or empty', () => {
  const missing = (revision: string) =>
    `This repository has no README.md at ${revision}. Use hfhub_get_repo for its tags or hfhub_list_files for its files.`;

  it('gives card_found false when there is none', async () => {
    hub.answer(PATH, recorded('entryNotFoundFile'));
    const { blocks, content, data } = await read();
    expect(data).toStrictEqual({
      ...ARGS,
      revision: 'main',
      card_found: false,
      sections: [],
      notice: missing('main'),
    });
    expect(content.opening).toEqual({
      Type: 'model',
      Repository: 'example-org/example-model',
      Revision: 'main',
      'Card found': 'false',
    });
    expect(blocks[0]).not.toContain(LEAD);
  });

  it('names the revision asked for, escaped, also when sections were asked for', async () => {
    hub.answer(
      '/example-org/example-model/raw/a%7Cb%2F%3Cc%3E/README.md',
      recorded('entryNotFoundFile'),
    );
    const { data } = await read({ ...ARGS, revision: 'a|b/<c>', sections: [3] });
    expect(data).toMatchObject({
      revision: 'a|b/<c>',
      card_found: false,
      sections: [],
      notice: missing('a\\|b/\\<c>'),
    });
  });

  it('keeps an old ID as it was sent, because a 404 names no address', async () => {
    const moved = '/openai-community/gpt2/raw/main/README.md';
    hub.answer('/gpt2/raw/main/README.md', movedTo(moved));
    hub.answer(moved, recorded('entryNotFoundFile'));
    const { data } = await read({ repo_type: 'model', repo_id: 'gpt2' });
    expect(data).toMatchObject({ repo_id: 'gpt2', card_found: false });
    expect(data).not.toHaveProperty('requested_id');
  });

  it('says that a README without a byte is empty', async () => {
    const { blocks, data } = await readText('');
    expect(data).toStrictEqual({
      ...ARGS,
      revision: 'main',
      card_found: true,
      commit: COMMIT,
      card_bytes: 0,
      sections: [],
      notice: 'This README.md is empty.',
    });
    expect(blocks[0]).not.toContain(LEAD);
  });
});

describe('a gated repository', () => {
  const GATED_CARD = '---\nlicense: llama3.1\nextra_gated_prompt: "### AGREEMENT"\n---\n# Model\n';

  it.each([
    ['model', ''],
    ['dataset', '/datasets'],
    ['space', '/spaces'],
  ])('gives its README from the address that is open for a %s', async (repo_type, prefix) => {
    const base = `${prefix}/example-org/example`;
    hub.answer(`${base}/raw/main/README.md`, recorded('gatedFile'));
    hub.answer(`${base}/resolve/main/README.md`, file(GATED_CARD));
    const { data } = await read({ repo_type, repo_id: 'example-org/example' });
    expect(data).toMatchObject({
      repo_id: 'example-org/example',
      card_found: true,
      commit: COMMIT,
    });
    expect(joined(data)).toBe(GATED_CARD);
    expect(data).not.toHaveProperty('notice');
    expect(paths()).toEqual([`${base}/raw/main/README.md`, `${base}/resolve/main/README.md`]);
  });

  it('keeps an old ID as it was sent, because the open address names no other', async () => {
    const moved = '/openai-community/gpt2/raw/main/README.md';
    hub.answer('/gpt2/raw/main/README.md', movedTo(moved));
    hub.answer(moved, recorded('gatedFile'));
    hub.answer('/gpt2/resolve/main/README.md', file(GATED_CARD));
    const { data } = await read({ repo_type: 'model', repo_id: 'gpt2' });
    expect(data).toMatchObject({ repo_id: 'gpt2', card_found: true });
    expect(data).not.toHaveProperty('requested_id');
  });

  it('keeps its ID when the open address leads to a copy the Hub keeps elsewhere', async () => {
    const copy = `/api/resolve-cache/models/example-org/example-model/${COMMIT}/README.md`;
    hub.answer('/example-org/example-model/raw/refs%2Fpr%2F1/README.md', recorded('gatedFile'));
    hub.answer(
      '/example-org/example-model/resolve/refs%2Fpr%2F1/README.md',
      movedTo(`${copy}?etag=%22b6e4f6ee%22`),
    );
    hub.answer(copy, file(GATED_CARD));
    const { data } = await read({ ...ARGS, revision: 'refs/pr/1' });
    expect(data).toMatchObject({ ...ARGS, revision: 'refs/pr/1', commit: COMMIT });
    expect(data).not.toHaveProperty('requested_id');
  });

  it('gives card_found false when it has no README', async () => {
    hub.answer(PATH, recorded('gatedFile'));
    hub.answer(RESOLVE_PATH, recorded('entryNotFoundFile'));
    const { data } = await read();
    expect(data).toMatchObject({ card_found: false, sections: [] });
  });

  it('gives revision_not_found for a revision it does not have', async () => {
    hub.answer('/example-org/example-model/raw/nope/README.md', recorded('gatedFile'));
    hub.answer(
      '/example-org/example-model/resolve/nope/README.md',
      recorded('revisionNotFoundFile'),
    );
    expectFailure(
      await failTool(readCard, { ...ARGS, revision: 'nope' }),
      failureOf('revision_not_found', JsonRpcErrorCode.NotFound),
    );
  });

  it('is not asked a second time once the caller has cancelled', async () => {
    const controller = new AbortController();
    hub.answer(PATH, () => {
      controller.abort();
      return recorded('gatedFile');
    });
    const failure = await failTool(readCard, ARGS, { signal: controller.signal });
    expect(failure.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(paths()).toEqual([PATH]);
  });
});

describe('metadata block', () => {
  const metadata = (text: string) => ({
    index: 0,
    kind: 'metadata',
    offset: 0,
    chars: text.length,
    text,
  });

  it.each([
    [
      'with comments, block text, and lists that look like headings and rules',
      '---\n# Card metadata\ntitle: "# Not a heading"\nextra_gated_prompt: >-\n  ## Terms\n\n  --- agree ---\nlanguage:\n- en\n- no\n---\n',
    ],
    ['that is empty', '---\n---\n'],
    ['with a blank line above it', '\n---\nlicense: mit\n---\n'],
    ['that is not valid YAML', '---\n{{ template }}: [\n\tlicense mit\n---\n'],
  ])('is section 0, %s', async (_case, block) => {
    const { data } = await readText(`${block}# Title\n`);
    expect(data.sections).toStrictEqual([
      metadata(block),
      {
        index: 1,
        kind: 'text',
        heading: 'Title',
        level: 1,
        offset: block.length,
        chars: 8,
        text: '# Title\n',
      },
    ]);
  });

  it('can be the whole card', async () => {
    const block = '---\nlicense: mit\n---\n';
    expect((await readText(block)).data.sections).toStrictEqual([metadata(block)]);
  });

  it.each([
    ['never closes', '---\nlicense: mit\n\n# Title\n'],
    ['comes after text', 'Intro.\n---\nlicense: mit\n---\n# Title\n'],
  ])('is not there when a --- line %s, and text still counts from 1', async (_case, card) => {
    const { data } = await readText(card);
    expect(data.sections).toMatchObject([
      { index: 1, kind: 'text' },
      { index: 2, kind: 'text', heading: 'Title' },
    ]);
    expect(joined(data)).toBe(card);
  });
});

describe('text', () => {
  it('has LF line endings, and card_bytes still gives the size of the file', async () => {
    const card = '---\r\nlicense: mit\r\n---\r\n# One\r\nOld Mac\rline\r\n';
    const { data } = await readText(card);
    expect(joined(data)).toBe('---\nlicense: mit\n---\n# One\nOld Mac\nline\n');
    expect(data.card_bytes).toBe(45);
    expect(data.sections.map(({ chars }) => chars)).toEqual([21, 19]);
  });

  it.each([
    ['ends without a line break', '# One\ntext'],
    ['ends with several', '# One\n\n\n\n'],
    ['has spaces at the ends of lines', '#  One  \n  text  \n\ttab\t\n'],
    ['holds characters outside the BMP', '# 🤗 模型\n𝐀 é\n'],
    ['has headings without text', '#\ntext\n##\n'],
    ['is blank', '\n \n'],
  ])('is given exactly on both surfaces when it %s', async (_case, card) => {
    expect(joined((await readText(card)).data)).toBe(card);
  });

  it('starts no section at a # line inside a fenced block', async () => {
    const card =
      '# One\n```python\n# comment\n```\n~~~\n## comment\n```\n# comment\n~~~\n````md\n```\n# comment\n```\n````\n## Two\n';
    const { data } = await readText(card);
    expect(data.sections.map(({ heading }) => heading)).toEqual(['One', 'Two']);
    expect(joined(data)).toBe(card);
  });

  it('starts no section inside a block whose opening line holds a line separator', async () => {
    const card = '# One\n```js\u2028x\n# comment\n```\n## Two\n';
    const { data } = await readText(card);
    expect(data.sections.map(({ heading }) => heading)).toEqual(['One', 'Two']);
    expect(joined(data)).toBe(card);
  });

  it('is given exactly after very many blank lines', async () => {
    const card = `${'\n'.repeat(100_000)}# One\n`;
    const { data } = await readText(card, { sections: [1] });
    expect(data.sections).toMatchObject([{ index: 1, heading: 'One', chars: card.length }]);
    expect(joined(data)).toBe(card);
  });

  it('cannot close the block it is shown in', async () => {
    const body =
      '# One\n```\ninside\n```\n``````\n`````` \n**Section:** 9 | **Kind:** text\n~~~~\n';
    const { content, data } = await readText(body);
    expect(data.sections).toHaveLength(1);
    expect(content.sections).toEqual([{ fields: expect.any(Object), text: body }]);
  });

  it('is given unchanged when it looks like Markdown, in a heading too', async () => {
    // A heading does not count the # run that closes it.
    const heading = HOSTILE_LINE.replace(/ #$/, '');
    const card = `---\ntitle: ${HOSTILE_LINE}\n---\n### ${HOSTILE_LINE}\n${HOSTILE_TEXT}\n`;
    const { content, data } = await readText(card);
    expect(data.sections.map((section) => section.heading)).toEqual([undefined, heading, 'l']);
    expect(content.sections[1]?.fields.Heading).toBe(heading);
    expect(joined(data)).toBe(card);
  });
});

describe('cache', () => {
  it('reads a revision once in 5 minutes, whichever sections are asked for', async () => {
    const noon = Date.parse('2026-12-22T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'], now: noon });
    hub.answer(PATH, file(SMALL_CARD), file('# New\n'));
    await read();
    vi.setSystemTime(noon + 5 * 60_000 - 1);
    expect((await read({ ...ARGS, sections: [2] })).data.sections).toHaveLength(1);
    expect(hub.requests()).toHaveLength(1);

    vi.setSystemTime(noon + 5 * 60_000);
    expect(joined((await read()).data)).toBe('# New\n');
  });
});

describe('failures', () => {
  it.each([
    [{ repo_id: 'a/b' }, 'repo_type'],
    [{ repo_type: 'model' }, 'repo_id'],
    [{ repo_type: 'paper', repo_id: 'a/b' }, 'repo_type'],
    [{ ...ARGS, path: 'README.md' }, 'path'],
  ])('refuses arguments outside the schema without a request: %j', async (args, field) => {
    const failure = await failTool(readCard, args);
    expect(failure.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(failure.text).toContain(field);
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    [''],
    ['a/b/c'],
    ['datasets/example-org/example-data'],
    ['https://huggingface.co/example-org/example-model/blob/main/README.md'],
    ['https://example.com/example-org/example-model'],
    [HOSTILE_LINE],
  ])('gives invalid_repo_id for the model %j, without a request', async (repo_id) => {
    expectFailure(
      await failTool(readCard, { repo_type: 'model', repo_id }),
      failureOf('invalid_repo_id'),
    );
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    ['a..b'],
    ['../main'],
    ['feature branch'],
    ['main~1'],
    ['main:README.md'],
    ['/main'],
    ['main/'],
    ['main.lock'],
    ['refs/.hidden'],
    ['x'.repeat(256)],
    [HOSTILE_LINE],
  ])('gives invalid_revision for %j, without a request', async (revision) => {
    expectFailure(await failTool(readCard, { ...ARGS, revision }), failureOf('invalid_revision'));
    expect(hub.requests()).toEqual([]);
  });

  it.each([
    ['repo_not_found', JsonRpcErrorCode.NotFound, () => recorded('repoNotFound')],
    ['revision_not_found', JsonRpcErrorCode.NotFound, () => recorded('revisionNotFoundFile')],
    [
      'repo_disabled',
      JsonRpcErrorCode.Forbidden,
      () =>
        new Response('', {
          status: 403,
          headers: { 'x-error-message': 'Access to this resource is disabled.' },
        }),
    ],
  ] as const)('gives %s when the Hub says so', async (reason, code, answer) => {
    hub.answer('/example-org/example-model/raw/v9/README.md', answer());
    const failure = await failTool(readCard, { ...ARGS, revision: 'v9' });
    expectFailure(failure, failureOf(reason, code));
    expect(failure.message).toContain('example-org/example-model');
  });

  it('reads a README stored in LFS up to 16 MiB on both surfaces', async () => {
    const hash = '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db';
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/readme';
    hub.answer(
      PATH,
      file(
        `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${SMALL_CARD.length}\n`,
      ),
    );
    hub.answer(
      `/example-org/example-model/resolve/${COMMIT}/README.md`,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.answer(cdnBase, new Response(SMALL_CARD));
    const { data } = await read();
    expect(data).toMatchObject({
      card_found: true,
      commit: COMMIT,
      card_bytes: SMALL_CARD.length,
    });
    expect(joined(data)).toBe(SMALL_CARD);
    expect(hub.requests()).toHaveLength(3);
  });

  it('gives not_text for a binary README stored in LFS', async () => {
    const hash = '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db';
    const binary = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]);
    const cdnBase = 'https://us.aws.cdn.hf.co/xet-bridge-us/example-repo/readme-bin';
    hub.answer(
      PATH,
      file(
        `version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize ${binary.byteLength}\n`,
      ),
    );
    hub.answer(
      `/example-org/example-model/resolve/${COMMIT}/README.md`,
      new Response(null, { status: 302, headers: { location: `${cdnBase}?sig=1` } }),
    );
    hub.answer(cdnBase, new Response(binary));
    const failure = await failTool(readCard, ARGS);
    expectFailure(failure, failureOf('not_text'));
    expect(failure.text).toContain('binary');
    expect(failure.text).toContain('5 bytes');
  });

  it('gives file_too_large in one request for a README stored in LFS over 16 MiB', async () => {
    const hash = '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db';
    hub.answer(
      PATH,
      file(`version https://git-lfs.github.com/spec/v1\noid sha256:${hash}\nsize 90868376\n`),
    );
    const failure = await failTool(readCard, ARGS);
    expectFailure(failure, failureOf('file_too_large'));
    for (const surface of [failure.message, failure.text]) {
      expect(surface).toContain('90868376');
      expect(surface).toContain(hash);
      expect(surface).toContain('16 MiB');
    }
    expect(hub.requests()).toHaveLength(1);
  });

  it('gives file_too_large without hitting storage for a gated LFS README over 16 MiB', async () => {
    const hash = '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db';
    const big = 16 * 1024 * 1024 + 1;
    hub.answer(PATH, recorded('gatedFile'));
    hub.answer(
      RESOLVE_PATH,
      new Response(null, {
        status: 302,
        headers: {
          location: 'https://us.aws.cdn.hf.co/xet-bridge-us/gated/huge-readme?sig=1',
          'x-repo-commit': COMMIT,
          'x-linked-size': String(big),
          'x-linked-etag': `"${hash}"`,
        },
      }),
    );
    const failure = await failTool(readCard, ARGS);
    expectFailure(failure, failureOf('file_too_large'));
    expect(failure.text).toContain(String(big));
    expect(failure.text).toContain(hash);
    expect(hub.requests()).toHaveLength(2);
  });

  it.each([
    ['is not UTF-8', new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
    ['holds a NUL', new TextEncoder().encode('# A\0')],
  ])('gives not_text for a README that %s', async (_case, body) => {
    hub.answer(PATH, file(body));
    const failure = await failTool(readCard, ARGS);
    expectFailure(failure, failureOf('not_text'));
    expect(failure.text).toContain('binary');
  });

  it('gives rate_limited with the wait the Hub names', async () => {
    hub.answer(PATH, quotaSpent(118));
    const failure = await failTool(readCard, ARGS);
    expectFailure(failure, failureOf('rate_limited', JsonRpcErrorCode.RateLimited));
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 118 });
    expect(failure.text).toContain('retry after 118');
  });
});
