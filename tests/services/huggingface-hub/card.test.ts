/**
 * @fileoverview Tests for README sectioning: the metadata block, ATX headings, fenced code, where each section starts, and the rule that joining every section gives back the card.
 * @module tests/services/huggingface-hub/card.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type CardSection, splitCard } from '@/services/huggingface-hub/card.js';
import { readContent, sliceText } from '@/services/huggingface-hub/text-file.js';
import { readCard } from '../../fixtures/huggingface-hub/read-card.js';

const joined = (sections: readonly CardSection[]): string =>
  sections.map(({ text }) => text).join('');

/** The headings found, as `level title`; a section without one is left out. */
const outline = (card: string): string[] =>
  splitCard(card)
    .filter(({ level }) => level !== undefined)
    .map(({ heading, level }) => `${level} ${heading ?? ''}`);

describe('metadata block', () => {
  it('is section 0, with both --- lines', () => {
    const metadata = '---\nlicense: mit\n---\n';
    const usage = '# Usage\n\nRun it.\n';
    expect(splitCard(metadata + usage)).toEqual([
      { index: 0, kind: 'metadata', offset: 0, chars: 21, text: metadata },
      { index: 1, kind: 'text', heading: 'Usage', level: 1, offset: 21, chars: 17, text: usage },
    ]);
  });

  it('leaves section 0 out when there is none, and text still counts from 1', () => {
    expect(splitCard('# Usage\n')).toEqual([
      {
        index: 1,
        kind: 'text',
        heading: 'Usage',
        level: 1,
        offset: 0,
        chars: 8,
        text: '# Usage\n',
      },
    ]);
  });

  it('can be the whole card', () => {
    const card = '---\nlicense: mit\n---\n';
    expect(splitCard(card)).toEqual([
      { index: 0, kind: 'metadata', offset: 0, chars: 21, text: card },
    ]);
  });

  it('can end the file without a line break', () => {
    const card = '---\nlicense: mit\n---';
    expect(splitCard(card)).toEqual([
      { index: 0, kind: 'metadata', offset: 0, chars: 20, text: card },
    ]);
  });

  it('can be empty', () => {
    expect(splitCard('---\n---\nText\n')).toEqual([
      { index: 0, kind: 'metadata', offset: 0, chars: 8, text: '---\n---\n' },
      { index: 1, kind: 'text', offset: 8, chars: 5, text: 'Text\n' },
    ]);
  });

  it('keeps # comments and headings inside it out of the outline', () => {
    const card = '---\n# a YAML comment\nprompt: |\n  ## Terms\n  # More\n---\n# Usage\n';
    expect(outline(card)).toEqual(['1 Usage']);
  });

  it('ends at a --- line in the first column, not at an indented one', () => {
    const metadata = '---\nprompt: |\n  Terms\n  ---\n  More terms\n---\n';
    expect(splitCard(`${metadata}# Usage\n`)[0]).toMatchObject({ index: 0, text: metadata });
  });

  it('is not read from an opening --- that never closes', () => {
    const card = '---\nJust a rule, then text.\n# Usage\n';
    expect(splitCard(card).map(({ index, kind }) => [index, kind])).toEqual([
      [1, 'text'],
      [2, 'text'],
    ]);
  });

  it('is not read from --- lines further down', () => {
    const card = 'Intro\n\n---\n\nMiddle\n\n---\n\nEnd\n';
    expect(splitCard(card)).toEqual([{ index: 1, kind: 'text', offset: 0, chars: 29, text: card }]);
  });
});

describe('text before the first heading', () => {
  it('is its own section', () => {
    expect(splitCard('Intro\n\n# Usage\n')).toEqual([
      { index: 1, kind: 'text', offset: 0, chars: 7, text: 'Intro\n\n' },
      {
        index: 2,
        kind: 'text',
        heading: 'Usage',
        level: 1,
        offset: 7,
        chars: 8,
        text: '# Usage\n',
      },
    ]);
  });

  it('opens the section that follows when it is blank', () => {
    expect(splitCard('---\na: 1\n---\n\n \n# Usage\nRun it.\n')).toEqual([
      { index: 0, kind: 'metadata', offset: 0, chars: 13, text: '---\na: 1\n---\n' },
      {
        index: 1,
        kind: 'text',
        heading: 'Usage',
        level: 1,
        offset: 13,
        chars: 19,
        text: '\n \n# Usage\nRun it.\n',
      },
    ]);
  });

  it('keeps the blank lines above it', () => {
    expect(splitCard('\n\nIntro\n# Usage\n').map(({ text }) => text)).toEqual([
      '\n\nIntro\n',
      '# Usage\n',
    ]);
  });

  it.each([
    ['a paragraph', 'Intro\n'],
    ['a heading', '# Usage\n'],
  ])('keeps very many blank lines above %s', (_case, line) => {
    const card = '\n'.repeat(100_000) + line;
    expect(splitCard(card).map(({ index, text }) => [index, text])).toEqual([[1, card]]);
  });
});

describe('a card without headings', () => {
  it('is one text section', () => {
    const card = 'One paragraph.\n\nAnother, no break at the end.';
    expect(splitCard(card)).toEqual([{ index: 1, kind: 'text', offset: 0, chars: 45, text: card }]);
  });

  it('has no sections when it is empty', () => {
    expect(splitCard('')).toEqual([]);
  });

  it.each(['\n', '\n\n  \n', '   '])('gives back the blank card %j', (card) => {
    expect(joined(splitCard(card))).toBe(card);
  });
});

describe('headings', () => {
  it.each([
    ['# One', '1 One'],
    ['## Two', '2 Two'],
    ['### Three', '3 Three'],
    ['#### Four', '4 Four'],
    ['##### Five', '5 Five'],
    ['###### Six', '6 Six'],
    ['   # Three spaces in', '1 Three spaces in'],
    ['#\tAfter a tab', '1 After a tab'],
    ['#    Padded   ', '1 Padded'],
    ['## Closed ##', '2 Closed'],
    ['# Closed by more ####   ', '1 Closed by more'],
    ['# Learn C#', '1 Learn C#'],
    ['# Issue #4', '1 Issue #4'],
    ['### **Bold** and [link](https://example.com)', '3 **Bold** and [link](https://example.com)'],
    // A heading may be empty.
    ['##', '2 '],
    ['## ', '2 '],
    ['### ###', '3 '],
  ])('reads %j', (line, expected) => {
    expect(outline(`${line}\ntext\n`)).toEqual([expected]);
    expect(outline(line)).toEqual([expected]);
  });

  it('leaves heading out of a section whose heading is empty', () => {
    expect(splitCard('##\ntext\n')).toEqual([
      { index: 1, kind: 'text', level: 2, offset: 0, chars: 8, text: '##\ntext\n' },
    ]);
  });

  it.each([
    '#hashtag',
    '####### Seven',
    '    # four spaces are code',
    '\t# a tab is code',
    'text # not at the start',
    '\\# escaped',
    '> # quoted',
    '| # | Name |',
  ])('does not read %j as one', (line) => {
    expect(outline(`${line}\n`)).toEqual([]);
  });

  it('ends a section at the next heading of any level', () => {
    const card = '# A\na\n### B\nb\n## C\n# D\n';
    expect(splitCard(card).map(({ index, text }) => [index, text])).toEqual([
      [1, '# A\na\n'],
      [2, '### B\nb\n'],
      [3, '## C\n'],
      [4, '# D\n'],
    ]);
  });

  it('counts chars in UTF-16 units', () => {
    const emoji = String.fromCharCode(0xd83d, 0xde00);
    expect(splitCard(`# ${emoji}\n`)[0]).toMatchObject({ heading: emoji, chars: 5 });
  });

  it('reads a heading padded with a very long run of spaces', () => {
    const gap = ' '.repeat(200_000);
    expect(outline(`#${gap}Title${gap}x${gap}##\n`)).toEqual([`1 Title${gap}x`]);
  });
});

describe('fenced code', () => {
  const HIDDEN = '# not a heading';

  it.each([
    ['backticks', ['```', HIDDEN, '```']],
    ['tildes', ['~~~', HIDDEN, '~~~']],
    ['a language', ['```python', HIDDEN, '```']],
    ['a language and options', ['```python title="run.py"', HIDDEN, '```']],
    ['tildes with a backtick in the info string', ['~~~ `x`', HIDDEN, '~~~']],
    ['three spaces of indentation', ['   ```bash', `   ${HIDDEN}`, '   ```']],
    ['a longer closing fence', ['```', HIDDEN, '`````']],
    ['spaces after the closing fence', ['```', HIDDEN, '```   ']],
    ['a shorter fence inside', ['````', '```', HIDDEN, '```', HIDDEN, '````']],
    ['the other fence character inside', ['```', '~~~', HIDDEN, '```']],
    ['a fence with an info string inside', ['```', '```python', HIDDEN, '```']],
    ['blank lines inside', ['```', '', HIDDEN, '', '```']],
    // Neither separator ends a line in Markdown, though a pattern's dot stops at both.
    ['a line separator in the info string', ['```js\u2028x', HIDDEN, '```']],
    ['a paragraph separator in the info string', ['~~~js\u2029x', HIDDEN, '~~~']],
    ['a line separator after the closing fence', ['```', HIDDEN, '```\u2028']],
  ])('hides # lines: %s', (_case, fence) => {
    expect(outline(['# Before', ...fence, '# After', ''].join('\n'))).toEqual([
      '1 Before',
      '1 After',
    ]);
  });

  it('runs to the end of the card when it never closes', () => {
    expect(outline(`# Before\n\`\`\`\n${HIDDEN}\n## nor this\n`)).toEqual(['1 Before']);
  });

  it('is not opened by a line of inline code', () => {
    expect(outline('```inline``` code\n# Heading\n')).toEqual(['1 Heading']);
    expect(outline('``\n# Heading\n')).toEqual(['1 Heading']);
    expect(outline('```inline\u2028``` code\n# Heading\n')).toEqual(['1 Heading']);
  });

  it('is not opened by a very long run of backticks with another later on its line', () => {
    const line = `${'`'.repeat(40_000)}${'a'.repeat(40_000)}\`\u2028`;
    expect(outline(`${line}\n# Heading\n`)).toEqual(['1 Heading']);
  });

  it('can come before the first heading', () => {
    expect(splitCard(`\`\`\`\n${HIDDEN}\n\`\`\`\n# Usage\n`).map(({ index }) => index)).toEqual([
      1, 2,
    ]);
  });

  // Inside a list item the fence is indented with the item, by up to three columns more or less at each end.
  it.each([
    ['opens deeper than it closes', ['- Run:', '', '    ```bash', '    ls', '  ```']],
    ['closes deeper than it opens', ['- Run:', '', '  ```bash', '  ls', '    ```']],
    ['sits in a nested list', ['1. One', '    - Two', '', '      ```', '      ls', '      ```']],
  ])('ends inside a list item when it %s', (_case, item) => {
    expect(outline([...item, '', '# After', ''].join('\n'))).toEqual(['1 After']);
  });
});

describe('recorded READMEs', () => {
  it('splits the long card at its 15 headings and at no code comment', () => {
    const card = readCard('long');
    expect(Buffer.byteLength(card)).toBeGreaterThan(24_000);
    expect(card).toContain('\n# Enable static cache and compile the forward pass\n');

    const [metadata, ...text] = splitCard(card);
    expect(metadata).toMatchObject({ index: 0, kind: 'metadata' });
    expect(metadata?.text.startsWith('---\nlanguage:\n- en\n')).toBe(true);
    expect(metadata?.text.endsWith('library_name: transformers\n---\n')).toBe(true);
    expect(text.map(({ heading, index, level }) => [index, level, heading])).toEqual([
      [1, 1, 'Whisper'],
      [2, 2, 'Usage'],
      [3, 2, 'Additional Speed & Memory Improvements'],
      [4, 3, 'Chunked Long-Form'],
      [5, 4, 'Torch compile'],
      [6, 4, 'Flash Attention 2'],
      [7, 4, 'Torch Scale-Product-Attention (SDPA)'],
      [8, 2, 'Model details'],
      [9, 2, 'Fine-Tuning'],
      [10, 3, 'Evaluated Use'],
      [11, 2, 'Training Data'],
      [12, 2, 'Performance and Limitations'],
      [13, 3, 'Evaluation by language'],
      [14, 2, 'Broader Implications'],
      [15, 3, 'BibTeX entry and citation info'],
    ]);
    expect(joined(splitCard(card))).toBe(card);
  });

  it('splits the short card into its metadata and one section without a heading', () => {
    const card = readCard('short');
    const [metadata, text, ...rest] = splitCard(card);
    expect(rest).toEqual([]);
    expect(metadata?.text.endsWith('pinned: false\n---\n')).toBe(true);
    expect(text).toEqual({
      index: 1,
      kind: 'text',
      offset: 128,
      chars: 98,
      text: '\nCheck out the configuration reference at https://huggingface.co/docs/hub/spaces-config-reference\n',
    });
    expect(joined(splitCard(card))).toBe(card);
  });
});

describe('offset', () => {
  const emoji = String.fromCodePoint(0x1f917);
  const bytesOf = (text: string) => new TextEncoder().encode(text);

  it.each<[string, string, number[]]>([
    ['with metadata', '---\na: 1\n---\n# One\ntext\n## Two\n', [0, 13, 24]],
    ['without metadata', '# One\ntext\n## Two\n', [0, 11]],
    ['with text before the first heading', 'Intro\n# One\n', [0, 6]],
    ['with blank lines at the top', '\n\n# One\n# Two\n', [0, 8]],
    ['with blank lines around its metadata', '\n---\na: 1\n---\n\n# One\n# Two\n', [0, 14, 21]],
    ['with CRLF line endings', '---\r\na: 1\r\n---\r\n# One\r\ntext\r\n# Two\r\n', [0, 13, 24]],
    ['with CR line endings', '---\ra: 1\r---\r# One\rtext\r# Two\r', [0, 13, 24]],
    ['with a byte order mark', '\uFEFF# One\n# Two\n', [0, 7]],
    ['with a byte order mark and metadata', '\uFEFF---\na: 1\n---\n# One\n', [0, 14]],
    ['with characters outside the BMP', `# ${emoji}\n${emoji}${emoji}\n# Two\n`, [0, 10]],
  ])('is where the file holds the section, in a card %s', (_case, card, offsets) => {
    const content = readContent(bytesOf(card));
    if (content.kind !== 'text') throw new Error(`Read as ${content.kind}.`);
    const sections = splitCard(content.text);
    expect(sections.map(({ offset }) => offset)).toEqual(offsets);
    for (const { chars, offset, text } of sections) {
      expect(sliceText(content.text, offset, chars).text).toBe(text);
    }
  });
});

describe('generated cards', () => {
  it('joins back into any text, with sections numbered in order', async () => {
    const line = fc.oneof(
      fc.constantFrom('---', '# A', '## B ##', '```', '````', '~~~', '```py', '    ```', '#', ''),
      fc.constantFrom(' ', '\t', 'text', '# in code', '---  ', ' ---', '\r', '# A\r'),
      fc.string({ unit: 'binary', maxLength: 8 }),
    );
    await fc.assert(
      fc.property(fc.array(line, { maxLength: 30 }), fc.boolean(), (lines, finalBreak) => {
        const card = lines.join('\n') + (finalBreak ? '\n' : '');
        const sections = splitCard(card);
        expect(joined(sections)).toBe(card);
        const first = sections[0]?.kind === 'metadata' ? 0 : 1;
        expect(sections.map(({ index }) => index)).toEqual(sections.map((_, i) => first + i));
        for (const { chars, index, kind, offset, text } of sections) {
          expect(chars).toBe(text.length);
          expect(card.slice(offset, offset + chars)).toBe(text);
          expect(kind).toBe(index === 0 ? 'metadata' : 'text');
        }
      }),
      { numRuns: 1_000 },
    );
  });

  /** A fenced block. Its body holds headings and the other kind of fence, but nothing that closes it. */
  const fence = fc
    .record({
      marker: fc.constantFrom('`', '~'),
      length: fc.integer({ min: 3, max: 5 }),
      info: fc.constantFrom('', 'python', 'json title=x', 'js\u2028x'),
      body: fc.array(fc.constantFrom('# comment', '## deeper', '', 'code', '---', 'OTHER')),
    })
    .map(({ body, info, length, marker }) => {
      const other = (marker === '`' ? '~' : '`').repeat(3);
      const run = marker.repeat(length);
      return [run + info, ...body.map((text) => (text === 'OTHER' ? other : text)), run];
    });
  const plain = fc.constantFrom('text', '#hashtag', '    # indented', '####### seven', '| # |');
  const block = fc.oneof(
    fence,
    fc.array(plain, { minLength: 1, maxLength: 3 }).map((lines) => [...lines, '']),
  );
  const blocks = fc.array(block, { maxLength: 4 }).map((items) => items.flat());
  const headed = fc.record({
    level: fc.integer({ min: 1, max: 6 }),
    heading: fc.constantFrom('Usage', 'Learn C#', '`code` and *more*', '--- x'),
    body: blocks,
  });

  it('finds exactly the headings a card was built from', async () => {
    await fc.assert(
      fc.property(
        fc.option(fc.constantFrom([], ['license: mit'], ['# comment', 'a: |', '  # b', '  ---'])),
        fc.integer({ min: 0, max: 2 }),
        blocks,
        fc.array(headed, { minLength: 1, maxLength: 5 }),
        (yaml, blankLines, intro, parts) => {
          const toText = (lines: readonly string[]) => lines.map((text) => `${text}\n`).join('');
          const expected: Omit<CardSection, 'chars' | 'index' | 'offset'>[] = parts.map(
            ({ body, heading, level }) => ({
              kind: 'text',
              heading,
              level,
              text: toText([`${'#'.repeat(level)} ${heading}`, ...body]),
            }),
          );
          if (intro.length > 0) expected.unshift({ kind: 'text', text: toText(intro) });
          // Blank lines above the first section belong to it.
          if (expected[0]) expected[0].text = '\n'.repeat(blankLines) + expected[0].text;
          const metadata = yaml ? toText(['---', ...yaml, '---']) : '';

          const card = metadata + expected.map(({ text }) => text).join('');
          const found = splitCard(card);
          if (yaml) expect(found.shift()).toMatchObject({ index: 0, text: metadata });
          expect(found).toEqual(
            expected.map((section, i) => ({
              ...section,
              index: i + 1,
              offset: expected
                .slice(0, i)
                .reduce((sum, { text }) => sum + text.length, metadata.length),
              chars: section.text.length,
            })),
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});
