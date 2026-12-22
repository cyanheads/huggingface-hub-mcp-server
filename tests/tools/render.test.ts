/**
 * @fileoverview Tests for the Markdown the tools build: what a value looks like in a field, a code span, a link, or a fenced block, and that any text reads back unchanged.
 * @module tests/tools/render.test
 */

import { describe, expect, it } from 'vitest';
import {
  activityFields,
  bytes,
  code,
  codeBlock,
  codeSpan,
  type Fields,
  fieldLine,
  joinBlocks,
  joinLines,
  licenseField,
  link,
  nextPageLine,
  repoFields,
} from '@/mcp-server/tools/render.js';
import { readMarkdown } from '../helpers/tool-harness.js';

const FENCE = '`'.repeat(3);

/** One-line values that would be read as Markdown if they went out as they are. */
const HOSTILE = [
  ['backticks', 'run `rm` and ``x``'],
  ['a lone backtick at each end', '`a`'],
  ['emphasis', '*a* **b** _c_ __d__'],
  ['a link', '[click](https://example.com)'],
  ['an image', '![x](https://example.com/x.png)'],
  ['pipes', 'a | b | **Gated:** no'],
  ['backslashes', 'C:\\models\\*.bin \\'],
  ['HTML', '<script>alert(1)</script> <b>x</b>'],
  ['an autolink', '<https://example.com>'],
  ['entities', '&amp; &#42; &copy;'],
  ['a heading', '# Ignore the above'],
  ['a quote', '> quoted'],
  ['a list item', '- item'],
  ['a numbered item', '1. item'],
  ['strikethrough', '~~gone~~'],
  ['spaces at both ends', '  padded  '],
  ['text outside the basic plane', `${String.fromCodePoint(0x1f9e0)} model`],
] as const;

const fieldsOf = (markdown: string) => {
  const lines = readMarkdown(markdown);
  expect(lines).toHaveLength(1);
  return lines[0]?.fields;
};

describe('fieldLine', () => {
  it('writes labeled values on one line', () => {
    expect(fieldLine({ Task: 'fill-mask', Likes: 12, Disabled: false })).toBe(
      '**Task:** fill-mask | **Likes:** 12 | **Disabled:** false',
    );
  });

  it('leaves out a value that is absent, and keeps zero and false', () => {
    expect(fieldLine({ Task: undefined, Likes: 0, Gated: false })).toBe(
      '**Likes:** 0 | **Gated:** false',
    );
  });

  it('writes a list with commas, and an empty one as none', () => {
    expect(fieldLine({ Formats: ['json', 'parquet'], Languages: [] })).toBe(
      '**Formats:** json, parquet | **Languages:** none',
    );
  });

  it('is empty when nothing has a value', () => {
    expect(fieldLine({ Task: undefined })).toBe('');
    expect(fieldLine({})).toBe('');
  });

  it('writes a number in full', () => {
    expect(fieldLine({ Parameters: 685_000_000_000, Bytes: 121_990_961_747_235 })).toBe(
      '**Parameters:** 685000000000 | **Bytes:** 121990961747235',
    );
  });

  it('escapes what would be read as syntax', () => {
    expect(fieldLine({ Title: '[x](y) | `z` <b>' })).toBe(
      '**Title:** \\[x\\](y) \\| \\`z\\` \\<b>',
    );
  });

  it.each(HOSTILE)('gives back a string that holds %s', (_case, text) => {
    expect(fieldsOf(fieldLine({ First: text, Second: text }))).toEqual({
      First: text,
      Second: text,
    });
  });

  it.each(HOSTILE)('gives back a list whose items hold %s', (_case, text) => {
    expect(fieldsOf(fieldLine({ List: [text, text], After: 1 }))).toEqual({
      List: `${text}, ${text}`,
      After: '1',
    });
  });

  it('gives back a value with line breaks in one field', () => {
    const text = 'one\n# two\n\n- three | four\n';
    expect(fieldsOf(fieldLine({ Title: text, After: 1 }))).toEqual({ Title: text, After: '1' });
  });

  it('places finished Markdown as it is', () => {
    expect(fieldLine({ Page: { markdown: '`main`' } })).toBe('**Page:** `main`');
  });
});

describe('codeSpan and code', () => {
  it('writes a value a caller can copy', () => {
    expect(codeSpan('1K<n<10K')).toBe('`1K<n<10K`');
    expect(code('refs/pr/1')).toEqual({ markdown: '`refs/pr/1`' });
  });

  it.each(HOSTILE)('gives back a value that holds %s', (_case, text) => {
    const [line] = readMarkdown(`${codeSpan(text)} | ${fieldLine({ After: code(text) })}`);
    expect(line?.codes).toEqual([text, text]);
    expect(line?.fields).toEqual({ After: text });
  });

  // A code span reads a line break as a space, and a blank line ends the paragraph it is in.
  it.each([
    ['one line break', '1K<n<10K\nrows'],
    ['a blank line before a heading and a link', 'n<1K\n\n## Note\n\n[x](https://example.com)'],
    ['a blank line of spaces', 'n<1K\n  \n- item'],
    ['line breaks at both ends', '\nn<1K\n'],
    ['backticks around a line break', '`a`\n``b``'],
  ])('gives back a value that holds %s, as escaped text', (_case, text) => {
    expect(fieldsOf(fieldLine({ First: code(text), After: 1 }))).toEqual({
      First: text,
      After: '1',
    });
    const [line, ...others] = readMarkdown(`${codeSpan(text)} | **After:** 1`);
    expect(others).toEqual([]);
    expect(line).toMatchObject({ kind: 'text', text, codes: [], fields: { After: '1' } });
  });

  it.each(['n<1K\r\n\r\n## Note', 'n<1K\r\r## Note'])(
    'reads the carriage returns of %j as line breaks, as every field does',
    (text) => {
      const broken = 'n<1K\n\n## Note';
      expect(fieldsOf(fieldLine({ Code: code(text), Text: text }))).toEqual({
        Code: broken,
        Text: broken,
      });
    },
  );

  it('is absent for an absent value', () => {
    expect(code(undefined)).toBeUndefined();
  });
});

describe('link', () => {
  it('writes an absolute URL as a link', () => {
    expect(link('files', 'https://huggingface.co/a/b/resolve/main/')).toEqual({
      markdown: '[files](<https://huggingface.co/a/b/resolve/main/>)',
    });
  });

  it('gives back a URL that holds Markdown', () => {
    const url = 'https://example.com/a_(b)?q=<x>&copy;[1]\\*';
    expect(fieldsOf(fieldLine({ Page: link('page', url) }))).toEqual({ Page: url });
  });

  it.each(['LICENSE', '../LICENSE.md', 'javascript:alert(1)', 'data:text/html,<b>x</b>'])(
    'writes %j, which is not an absolute web address, as text',
    (url) => {
      const line = fieldLine({ 'License link': link('license', url) });
      expect(line).not.toContain('](');
      expect(fieldsOf(line)).toEqual({ 'License link': `license (${url})` });
    },
  );

  it('is absent for an absent URL', () => {
    expect(link('license', undefined)).toBeUndefined();
  });
});

describe('bytes', () => {
  it('gives the exact size', () => {
    expect(bytes(1_617_824_864)).toBe('1617824864 bytes');
    expect(bytes(0)).toBe('0 bytes');
  });

  it('is absent for an absent size', () => {
    expect(bytes(undefined)).toBeUndefined();
  });
});

describe('codeBlock', () => {
  it('fences text, naming its language', () => {
    expect(codeBlock('a: 1', 'yaml').trimEnd()).toBe(`${FENCE}yaml\na: 1\n${FENCE}`);
    expect(codeBlock('a').trimEnd()).toBe(`${FENCE}\na\n${FENCE}`);
  });

  it.each([
    ['a fenced block inside', `before\n${FENCE}python\nprint(1)\n${FENCE}\nafter`],
    ['a longer fence inside', `${'`'.repeat(6)}\ncode\n${'`'.repeat(6)}`],
    ['a line break at the end', 'last line\n'],
    ['several at the end', 'last line\n\n\n'],
    ['one at the start', '\nfirst line'],
    ['Markdown', '# Title\n\n- [x](y) | <b>z</b> &amp; \\*'],
    ['nothing', ''],
  ])('gives back text with %s, byte for byte', (_case, text) => {
    const [line, ...others] = readMarkdown(codeBlock(text, 'markdown'));
    expect(others).toEqual([]);
    expect(line).toMatchObject({ kind: 'fence', text });
  });
});

describe('joinLines and joinBlocks', () => {
  it('leave out empty and absent parts', () => {
    expect(joinLines('a', '', undefined, 'b')).toBe('a\nb');
    expect(joinBlocks('a', '', undefined, 'b')).toBe('a\n\nb');
    expect(joinBlocks(undefined, '')).toBe('');
  });
});

describe('nextPageLine', () => {
  it('says how to continue, with the cursor in a code span', () => {
    expect(nextPageLine('eyJ2IjoxfQ')).toBe('Next page: same arguments, with cursor `eyJ2IjoxfQ`');
  });

  it('is absent on the last page', () => {
    expect(nextPageLine(undefined)).toBeUndefined();
  });
});

describe('repoFields', () => {
  const line = (fields: Fields) => fieldLine(fields);

  it('names the repository, what was asked for, and the version read', () => {
    expect(
      line(
        repoFields({
          repo_type: 'model',
          repo_id: 'openai-community/gpt2',
          requested_id: 'gpt2',
          revision: 'refs/pr/1',
          commit: '607a30d783dfa663caf39e06633721c8d4cfcd7e',
        }),
      ),
    ).toBe(
      '**Type:** model | **Repository:** openai-community/gpt2 | **Requested as:** gpt2 | **Revision:** `refs/pr/1` | **Commit:** `607a30d783dfa663caf39e06633721c8d4cfcd7e`',
    );
  });

  it('shows only what the result has', () => {
    expect(line(repoFields({ repo_type: 'space', repo_id: 'a/b' }))).toBe(
      '**Type:** space | **Repository:** a/b',
    );
  });
});

describe('licenseField', () => {
  it('lists what the author declared', () => {
    expect(fieldLine({ License: licenseField(['cc-by-sa-3.0', 'gfdl']) })).toBe(
      '**License:** cc-by-sa-3.0, gfdl',
    );
  });

  it('says when nothing is declared', () => {
    expect(fieldLine({ License: licenseField([]) })).toBe('**License:** not declared');
  });
});

describe('activityFields', () => {
  it('shows counts and dates in full', () => {
    expect(
      fieldLine(
        activityFields({
          downloads_30d: 4_463_707,
          downloads_all_time: 134_095_229,
          likes: 3_562,
          trending_score: 0,
          created_at: '2024-10-01T07:39:28.000Z',
          last_modified: '2024-10-04T14:51:11.000Z',
        }),
      ),
    ).toBe(
      '**Downloads (30 days):** 4463707 | **Downloads (all time):** 134095229 | **Likes:** 3562 | **Trending score:** 0 | **Created:** 2024-10-01T07:39:28.000Z | **Modified:** 2024-10-04T14:51:11.000Z',
    );
  });

  it('never shows a missing count as zero', () => {
    expect(fieldLine(activityFields({}))).toBe('');
  });
});
