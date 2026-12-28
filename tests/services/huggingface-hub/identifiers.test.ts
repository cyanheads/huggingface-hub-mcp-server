/**
 * @fileoverview Tests for the identifier parsers: every form a repository ID may take, the git ref-name rules, path rules, arXiv IDs, and reading the current ID from a final address.
 * @module tests/services/huggingface-hub/identifiers.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  currentRepoId,
  isNamespace,
  parseArxivId,
  parsePath,
  parseRepoId,
  parseRevision,
} from '@/services/huggingface-hub/identifiers.js';
import type { RepoType } from '@/services/huggingface-hub/types.js';

const char = (code: number): string => String.fromCharCode(code);

const HIGH_SURROGATE = char(0xd83d);
const LOW_SURROGATE = char(0xde00);
const EMOJI = HIGH_SURROGATE + LOW_SURROGATE;

const accepted = (value: string) => ({ ok: true, value });
const refused = { ok: false, message: expect.any(String) };

/** The refusal's text; fails the test when the input was accepted. */
function refusal(parsed: ReturnType<typeof parseRepoId>): string {
  if (parsed.ok) throw new Error(`Expected a refusal, got ${JSON.stringify(parsed.value)}.`);
  return parsed.message;
}

/** Any string, lone surrogates and control characters included, weighted toward the characters URLs and refs treat specially. */
const hostileText = fc
  .array(
    fc.oneof(
      fc.constantFrom('/', '.', '..', '%2e', '%2F', '%', '\\', '?', '#', '@', '{', ':', '-', '_'),
      fc.constantFrom('a', 'Z', '0', 'main', 'org', ' ', EMOJI),
      fc.integer({ min: 0, max: 0xffff }).map(char),
    ),
    { maxLength: 12 },
  )
  .map((pieces) => pieces.join(''));

/** Whether a URL built from these segments, each encoded on its own, still has them all after the URL parser ran. */
function survivesUrlParser(segments: readonly string[]): boolean {
  const pathname = `/${segments.map(encodeURIComponent).join('/')}`;
  const url = new URL(`https://huggingface.co${pathname}`);
  return url.origin === 'https://huggingface.co' && url.pathname === pathname;
}

describe('parseRepoId', () => {
  describe('accepted forms', () => {
    it.each<[string, RepoType, string]>([
      ['example-org/example-model', 'model', 'example-org/example-model'],
      ['example-org/example-data', 'dataset', 'example-org/example-data'],
      ['example-org/example-space', 'space', 'example-org/example-space'],
      // A legacy ID without a namespace, which models and datasets have.
      ['example-model', 'model', 'example-model'],
      ['example-data', 'dataset', 'example-data'],
      // A type prefix that agrees with repo_type.
      ['models/example-org/example-model', 'model', 'example-org/example-model'],
      ['datasets/example-org/example-data', 'dataset', 'example-org/example-data'],
      ['spaces/example-org/example-space', 'space', 'example-org/example-space'],
      ['datasets/example-data', 'dataset', 'example-data'],
      // Hub addresses.
      ['https://huggingface.co/example-org/example-model', 'model', 'example-org/example-model'],
      [
        'https://huggingface.co/datasets/example-org/example-data',
        'dataset',
        'example-org/example-data',
      ],
      [
        'https://huggingface.co/spaces/example-org/example-space',
        'space',
        'example-org/example-space',
      ],
      ['https://hf.co/example-org/example-model', 'model', 'example-org/example-model'],
      ['http://huggingface.co/example-org/example-model', 'model', 'example-org/example-model'],
      ['https://hf.co/datasets/example-org/example-data', 'dataset', 'example-org/example-data'],
      ['https://huggingface.co/example-model', 'model', 'example-model'],
      // As a browser's address bar shows them, without the scheme.
      ['huggingface.co/example-org/example-model', 'model', 'example-org/example-model'],
      ['huggingface.co/datasets/example-org/example-data', 'dataset', 'example-org/example-data'],
      ['hf.co/spaces/example-org/example-space', 'space', 'example-org/example-space'],
      ['huggingface.co/example-model', 'model', 'example-model'],
      // The Hub redirects the www name to the bare one.
      ['www.huggingface.co/example-org/example-model', 'model', 'example-org/example-model'],
      ['www.hf.co/example-org/example-model', 'model', 'example-org/example-model'],
      [
        'https://www.huggingface.co/datasets/example-org/example-data',
        'dataset',
        'example-org/example-data',
      ],
      ['hf://example-org/example-model', 'model', 'example-org/example-model'],
      ['hf://models/example-org/example-model', 'model', 'example-org/example-model'],
      ['hf://datasets/example-org/example-data', 'dataset', 'example-org/example-data'],
      ['hf://spaces/example-org/example-space', 'space', 'example-org/example-space'],
      // A URL's scheme and host ignore case; its query and fragment are not part of the path.
      ['HTTPS://HuggingFace.co/example-org/example-model', 'model', 'example-org/example-model'],
      [
        'https://huggingface.co/example-org/example-model?library=transformers#usage',
        'model',
        'example-org/example-model',
      ],
    ])('reads %j as a %s', (input, repoType, id) => {
      expect(parseRepoId(repoType, input)).toEqual(accepted(id));
    });

    it.each<[string, RepoType, string]>([
      ['openai/whisper\u2011large\u2011v3', 'model', 'openai/whisper-large-v3'],
      ['sentence\u2013transformers/all\u2212MiniLM', 'model', 'sentence-transformers/all-MiniLM'],
      ['\u201copenai/whisper-large-v3\u201d', 'model', 'openai/whisper-large-v3'],
      ['"openai/whisper-large-v3"', 'model', 'openai/whisper-large-v3'],
      ["' example\u2011org/example-data '", 'dataset', 'example-org/example-data'],
      ['\u00abspaces/example\u2011org/demo\u00bb', 'space', 'example-org/demo'],
      [
        '\u201chttps://huggingface.co/datasets/example\u2011org/example\u2011data/?x="y"\u201d',
        'dataset',
        'example-org/example-data',
      ],
      ['"huggingface.co/example\u2011model"', 'model', 'example-model'],
      ['hf://datasets/example\u2011org/example-data', 'dataset', 'example-org/example-data'],
    ])('reads the dashes and quotes of %j as plain', (input, repoType, id) => {
      expect(parseRepoId(repoType, input)).toEqual(accepted(id));
    });

    it('trims the input', () => {
      expect(parseRepoId('model', '  example-org/example-model\n')).toEqual(
        accepted('example-org/example-model'),
      );
    });

    it.each([
      'Org_1/Model.v2-beta_3',
      'a/b',
      '0/9',
      '_org/_model_',
      'org/tree',
      `${'o'.repeat(96)}/${'m'.repeat(96)}`,
    ])('keeps the case and punctuation of %j', (id) => {
      expect(parseRepoId('model', id)).toEqual(accepted(id));
    });
  });

  describe('a type that contradicts repo_type', () => {
    it.each<[string, RepoType, string]>([
      ['datasets/example-org/example-data', 'model', 'dataset'],
      ['models/example-org/example-model', 'space', 'model'],
      ['spaces/example-org/example-space', 'dataset', 'space'],
      ['https://huggingface.co/datasets/example-org/example-data', 'space', 'dataset'],
      ['https://hf.co/spaces/example-org/example-space', 'model', 'space'],
      ['hf://datasets/example-org/example-data', 'model', 'dataset'],
      // An address without a type prefix names a model.
      ['https://huggingface.co/example-org/example-data', 'dataset', 'model'],
      ['huggingface.co/example-org/example-data', 'dataset', 'model'],
      ['hf://example-org/example-space', 'space', 'model'],
    ])('refuses %j as a %s and names both types', (input, repoType, statedType) => {
      const message = refusal(parseRepoId(repoType, input)).replace(input, '');
      expect(message).toMatch(new RegExp(`\\b${statedType}\\b`));
      expect(message).toMatch(new RegExp(`\\b${repoType}\\b`));
    });
  });

  describe('a URL that continues past the repository', () => {
    it.each<[string, RepoType, string]>([
      ['https://huggingface.co/org/name/tree/v1', 'model', 'org/name'],
      ['https://huggingface.co/org/name/blob/main/x', 'model', 'org/name'],
      ['https://huggingface.co/org/name/resolve/main/config.json', 'model', 'org/name'],
      ['https://huggingface.co/org/name/discussions/7', 'model', 'org/name'],
      ['huggingface.co/org/name/tree/v1', 'model', 'org/name'],
      ['https://huggingface.co/datasets/org/data/tree/main/data', 'dataset', 'org/data'],
      ['https://hf.co/spaces/org/demo/blob/main/app.py', 'space', 'org/demo'],
      ['hf://datasets/org/data/train.csv', 'dataset', 'org/data'],
      ['https://huggingface.co/legacy-name/tree/main', 'model', 'legacy-name'],
      ['https://huggingface.co/datasets/legacy-data/blob/main/x', 'dataset', 'legacy-data'],
    ])('refuses %j, names the ID, and points at revision and path', (input, repoType, id) => {
      const message = refusal(parseRepoId(repoType, input)).replace(input, '');
      expect(message).toMatch(new RegExp(`(?<![\\w/])${id}(?![\\w/])`));
      expect(message).toContain('revision');
      expect(message).toContain('path');
    });
  });

  describe('an ID that names no repository', () => {
    it.each<[string, RepoType]>([
      ['api/models', 'model'],
      ['api/whoami-v2', 'model'],
      ['api', 'model'],
      ['models/api/spaces', 'model'],
      ['datasets/api/models', 'dataset'],
      ['api/spaces', 'space'],
      // A model's file address starts with its ID, so these would read a dataset or a Space.
      ['models/datasets/squad', 'model'],
      ['models/spaces/demo', 'model'],
      ['datasets', 'model'],
      ['https://huggingface.co/datasets', 'model'],
      ['https://huggingface.co/models', 'model'],
      ['datasets/spaces/demo', 'dataset'],
      // The API address of a repository, copied whole.
      ['https://huggingface.co/api/models/org/name', 'model'],
      ['https://huggingface.co/api/datasets/org/name', 'dataset'],
      // Fixed routes below /api/spaces/.
      ['zero-gpu/quota', 'space'],
      ['https://huggingface.co/spaces/zero-gpu/quota', 'space'],
    ])('refuses %j as a %s and says it is an address of the Hub itself', (input, repoType) => {
      const message = refusal(parseRepoId(repoType, input)).replace(input, '');
      expect(message).toContain('names no repository');
      expect(message).toContain('the Hub itself');
    });

    it.each([
      'semantic-search',
      'featured',
      'hardware',
      'templates',
      'example-space',
      'spaces/semantic-search',
      'https://huggingface.co/spaces/semantic-search',
      'https://huggingface.co/spaces/example-space/tree/main',
      'hf://spaces/example-space',
    ])('refuses %j as a Space, since every Space ID has a namespace', (input) => {
      const message = refusal(parseRepoId('space', input)).replace(input, '');
      expect(message).toContain('names no repository');
      expect(message).toContain('namespace/name');
    });

    it.each<[string, RepoType]>([
      ['semantic-search', 'model'],
      ['templates', 'dataset'],
      ['zero-gpu/quota', 'model'],
      ['zero-gpu/demo', 'space'],
      ['example-org/semantic-search', 'space'],
      ['example-org/api', 'model'],
      ['example-org/datasets', 'model'],
      ['api-example/models', 'model'],
      // The Hub's routes are lowercase, and other spellings are looked up as names.
      ['API/models', 'model'],
      ['Datasets/example-data', 'model'],
    ])('accepts %j as a %s', (id, repoType) => {
      expect(parseRepoId(repoType, id)).toEqual(accepted(id));
    });

    it.each<[string, RepoType, string]>([
      ['models/datasets/squad', 'model', ': datasets is'],
      ['https://huggingface.co/api/models/org/name', 'model', ': api is'],
      ['zero-gpu/quota', 'space', ': zero-gpu/quota is'],
    ])('names the part of %j that is the address', (input, repoType, words) => {
      expect(refusal(parseRepoId(repoType, input))).toContain(words);
    });

    it('names both types first when a prefix contradicts repo_type', () => {
      const message = refusal(parseRepoId('space', 'datasets/example-data'));
      expect(message).toContain('names a dataset, not a space');
    });
  });

  describe('any other host or scheme', () => {
    it.each([
      'https://example.com/org/name',
      'https://huggingface.co.example.com/org/name',
      'https://huggingface.co@example.com/org/name',
      'https://example.com/https://huggingface.co/org/name',
      'https://cdn-lfs.huggingface.co/org/name',
      'https://datasets-server.huggingface.co/org/name',
      'https://notthf.co/org/name',
      'https://huggingface.co\\@example.com/org/name',
      '//huggingface.co/org/name',
      'ftp://huggingface.co/org/name',
      'file:///etc/passwd',
      'git@hf.co:org/name',
      'javascript:alert(1)',
      's3://org/name',
    ])('refuses %j', (input) => {
      expect(parseRepoId('model', input)).toEqual(refused);
    });
  });

  describe('text that is not an ID', () => {
    it.each([
      ['nothing', ''],
      ['spaces', '   '],
      ['a slash', '/'],
      ['three parts', 'a/b/c'],
      ['an empty namespace', '/name'],
      ['an empty middle part', 'org//name'],
      ['a space inside', 'org/my model'],
      ['a line break inside', 'org/na\nme'],
      ['two hyphens in a row', 'org/na--me'],
      ['two hyphens in the namespace', 'o--rg/name'],
      ['two dots inside', 'org/na..me'],
      ['a .git ending', 'org/name.git'],
      ['a .git ending without a namespace', 'name.git'],
      ['a leading hyphen', 'org/-name'],
      ['a trailing hyphen', 'org/name-'],
      ['a leading dot', 'org/.name'],
      ['a trailing dot', 'org/name.'],
      ['a namespace that ends with a dot', 'org./name'],
      ['a 97-character name', `org/${'n'.repeat(97)}`],
      ['a 97-character namespace', `${'n'.repeat(97)}/name`],
      ['a letter outside ASCII', `org/mod${char(0xe8)}le`],
      ['a control character', `org/na${char(0)}me`],
      ['a lone high surrogate', `org/na${HIGH_SURROGATE}me`],
      ['a lone low surrogate', `org/na${LOW_SURROGATE}me`],
      ['a hub address alone', 'https://huggingface.co'],
      ['a hub address with only a slash', 'https://huggingface.co/'],
      ['the hostname alone', 'huggingface.co'],
      ['hf:// alone', 'hf://'],
    ])('refuses %s', (_case, input) => {
      expect(parseRepoId('model', input)).toEqual(refused);
    });

    it.each([
      ['a quote inside, which dropped could name another repository', 'org/na"me'],
      ['a quote at one end', '\u201corg/name'],
      ['a quote around one part', '"org"/name'],
      ['two pairs of quotes', '""org/name""'],
      ['quotes around nothing', '\u201c\u201d'],
      ['a dash that would be a trailing hyphen', 'org/name\u2013'],
      ['two dashes in a row', 'org/na\u2013\u2013me'],
      ['a letter with an accent, in quotes', '"org/mod\u00e8le"'],
    ])('refuses %s, and quotes the text as written', (_case, input) => {
      expect(refusal(parseRepoId('model', input))).toBe(
        `"${input}" is not a Hub repository ID in the form namespace/name.`,
      );
    });

    it.each([
      [
        '\u201cdatasets/example\u2011org/example-data\u201d',
        '"\u201cdatasets/example\u2011org/example-data\u201d" names a dataset, not a model.',
      ],
      [
        'https://huggingface.co/example\u2011org/example/tree/v\u20111',
        '"https://huggingface.co/example\u2011org/example/tree/v\u20111" continues past the repository example-org/example. Pass example-org/example alone, and give a revision or path in its own input.',
      ],
    ])('says what is wrong with %j by the ID it reads there', (input, message) => {
      expect(refusal(parseRepoId('model', input))).toBe(message);
    });

    it('refuses an ID whose name is empty', () => {
      expect(parseRepoId('model', 'example-org/')).toEqual(refused);
    });

    it.each([
      '..',
      '.',
      'org/..',
      'org/.',
      '../name',
      '../../api/whoami-v2',
      '%2e%2e',
      'org/%2e%2e',
      '%2e%2e/%2e%2e',
      'org/.%2e',
      'org%2Fname',
      'org%2fname',
      'org/name%2Ftree%2Fmain',
      'org\\name',
      'org/name?x=1',
      'org/name#x',
      'https://huggingface.co/org/..',
      'https://huggingface.co/../api/whoami-v2',
      'https://huggingface.co/org/%2e%2e',
      'https://huggingface.co/org%2Fname',
      'hf://datasets/../name',
    ])('refuses the traversal or encoded form %j', (input) => {
      expect(parseRepoId('model', input)).toEqual(refused);
    });
  });

  it('takes at most 300 characters', () => {
    const address = 'https://huggingface.co/org/name?q=';
    expect(parseRepoId('model', address.padEnd(300, 'x'))).toEqual(accepted('org/name'));
    expect(parseRepoId('model', address.padEnd(301, 'x'))).toEqual(refused);
  });

  it('accepts only IDs that survive the URL parser', async () => {
    await fc.assert(
      fc.property(hostileText, fc.constantFrom('', 'org/', 'https://hf.co/'), (text, prefix) => {
        const parsed = parseRepoId('model', prefix + text);
        if (!parsed.ok) return;
        const parts = parsed.value.split('/');
        expect(parts.length).toBeLessThanOrEqual(2);
        expect(survivesUrlParser(parts)).toBe(true);
        // Every ID character is one a URL path carries unencoded.
        expect(parts.map(encodeURIComponent)).toEqual(parts);
      }),
      { numRuns: 2_000 },
    );
  });
});

describe('isNamespace', () => {
  it.each(['Qwen', 'a', '01-ai', 'example_org', 'a.b', 'a.git', '_x', 'x'.repeat(96)])(
    'takes %j',
    (name) => {
      expect(isNamespace(name)).toBe(true);
    },
  );

  it.each([
    '',
    ' ',
    '.',
    '..',
    'a..b',
    'a--b',
    'a/b',
    'Qwen/',
    'two words',
    '@qwen',
    '%2e%2e',
    '-a',
    'a-',
    'a?b',
    'a#b',
    'a\\b',
    'a\n',
    'sentence\u2011transformers',
    '\u00e9cole',
    'x'.repeat(97),
  ])('refuses %j', (text) => {
    expect(isNamespace(text)).toBe(false);
  });
});

describe('parseRevision', () => {
  it.each([
    'main',
    'v1.0',
    'v1.0.0-rc.1',
    'feature/new-tokenizer',
    '41f01f3fe87f28c78e2fbf8b568835947dd65ed9',
    '41f01f3',
    'refs/pr/1',
    'refs/convert/parquet',
    'a@b',
    'a{b}',
    'main.locked',
    'main.lock/x',
    `emoji-${EMOJI}`,
    // Encoded text is a literal name: nothing decodes it, and its % is encoded again.
    '%2e%2e',
    'refs%2Fpr%2F1',
  ])('accepts %j unchanged', (revision) => {
    expect(parseRevision(revision)).toEqual(accepted(revision));
  });

  it('takes at most 255 characters', () => {
    expect(parseRevision('r'.repeat(255))).toEqual(accepted('r'.repeat(255)));
    expect(parseRevision('r'.repeat(256))).toEqual(refused);
  });

  it.each([
    ['nothing', ''],
    ['a space inside', 'my branch'],
    ['a tab inside', 'my\tbranch'],
    ['a line break inside', 'my\nbranch'],
    ['a no-break space inside', `my${char(0xa0)}branch`],
    ['a line separator inside', `my${char(0x2028)}branch`],
    ['NUL', `ma${char(0)}in`],
    ['the control character 0x1F', `ma${char(0x1f)}in`],
    ['DEL', `ma${char(0x7f)}in`],
    ['the control character 0x9F', `ma${char(0x9f)}in`],
    ['a lone high surrogate', `main${HIGH_SURROGATE}`],
    ['a lone low surrogate', `${LOW_SURROGATE}main`],
    ['a reversed surrogate pair', LOW_SURROGATE + HIGH_SURROGATE],
    ['~', 'main~1'],
    ['^', 'main^'],
    [':', 'main:README.md'],
    ['?', 'main?x=1'],
    ['*', 'refs/*'],
    ['[', 'v[1]'],
    ['a backslash', 'a\\b'],
    ['..', '..'],
    ['.. inside', 'main..dev'],
    ['.. as a component', 'refs/../main'],
    ['.', '.'],
    ['//', 'refs//main'],
    ['@{', 'main@{1}'],
    ['a leading slash', '/main'],
    ['a trailing slash', 'main/'],
    ['a slash alone', '/'],
    ['a trailing dot', 'main.'],
    ['a .lock ending', 'main.lock'],
    ['a component .lock ending', 'refs/heads/main.lock'],
    ['a leading dot', '.main'],
    ['a component that starts with a dot', 'refs/.hidden'],
  ])('refuses %s', (_case, revision) => {
    expect(parseRevision(revision)).toEqual(refused);
  });

  it('drops whitespace at either end', () => {
    for (const revision of [' main', 'main ', 'main\n']) {
      expect(parseRevision(revision)).toEqual({ ok: true, value: 'main' });
    }
  });

  it('accepts only revisions that survive the URL parser as one segment', async () => {
    await fc.assert(
      fc.property(hostileText, (text) => {
        const parsed = parseRevision(text);
        if (parsed.ok) {
          expect(survivesUrlParser(['api', 'models', 'org', 'name', 'tree', parsed.value])).toBe(
            true,
          );
        }
      }),
      { numRuns: 2_000 },
    );
  });
});

describe('parsePath', () => {
  it.each([
    ['README.md', 'README.md'],
    ['onnx/model.onnx', 'onnx/model.onnx'],
    ['.gitattributes', '.gitattributes'],
    ['a/.hidden/b', 'a/.hidden/b'],
    ['...', '...'],
    ['data/train-00000 of 1.csv', 'data/train-00000 of 1.csv'],
    [`img/${EMOJI}.png`, `img/${EMOJI}.png`],
    ['a?b#c', 'a?b#c'],
    // One slash at each end is dropped.
    ['/config.json', 'config.json'],
    ['onnx/', 'onnx'],
    ['/onnx/', 'onnx'],
    // Encoded text is a literal name.
    ['%2e%2e', '%2e%2e'],
    ['%2e%2e/%2e%2e', '%2e%2e/%2e%2e'],
    ['a%2Fb', 'a%2Fb'],
  ])('reads %j as %j', (input, path) => {
    expect(parsePath(input)).toEqual(accepted(path));
  });

  it('takes at most 1,024 characters', () => {
    expect(parsePath('p'.repeat(1_024))).toEqual(accepted('p'.repeat(1_024)));
    expect(parsePath('p'.repeat(1_025))).toEqual(refused);
  });

  it.each([
    ['nothing', ''],
    ['spaces', '  '],
    ['a slash alone', '/'],
    ['two slashes', '//'],
    ['a second leading slash', '//a'],
    ['a second trailing slash', 'a//'],
    ['an empty middle segment', 'a//b'],
    ['.', '.'],
    ['..', '..'],
    ['/..', '/..'],
    ['a leading ..', '../config.json'],
    ['.. in the middle', 'a/../../b'],
    ['.. at the end', 'a/..'],
    ['. in the middle', 'a/./b'],
    ['NUL', `a${char(0)}b`],
    ['a tab', 'a\tb'],
    ['a line break', 'a\nb'],
    ['a carriage return at the end', 'a\r'],
    ['DEL', `a${char(0x7f)}`],
    ['the control character 0x85', `a${char(0x85)}`],
    ['a lone high surrogate', `a${HIGH_SURROGATE}`],
    ['a lone low surrogate', `${LOW_SURROGATE}a`],
  ])('refuses %s', (_case, input) => {
    expect(parsePath(input)).toEqual(refused);
  });

  it('accepts only paths that survive the URL parser segment by segment', async () => {
    await fc.assert(
      fc.property(hostileText, (text) => {
        const parsed = parsePath(text);
        if (parsed.ok) expect(survivesUrlParser(parsed.value.split('/'))).toBe(true);
      }),
      { numRuns: 2_000 },
    );
  });
});

describe('parseArxivId', () => {
  it.each([
    ['2401.12345', '2401.12345'],
    ['0704.0001', '0704.0001'],
    ['2401.12345v2', '2401.12345'],
    ['2401.12345v12', '2401.12345'],
    ['arXiv:2401.12345', '2401.12345'],
    ['arxiv:2401.12345v3', '2401.12345'],
    ['https://arxiv.org/abs/2401.12345', '2401.12345'],
    ['http://arxiv.org/abs/2401.12345v1', '2401.12345'],
    ['https://www.arxiv.org/abs/2401.12345', '2401.12345'],
    ['https://export.arxiv.org/abs/2401.12345', '2401.12345'],
    ['https://arxiv.org/pdf/2401.12345v1', '2401.12345'],
    ['https://arxiv.org/pdf/2401.12345v1.pdf', '2401.12345'],
    ['https://arxiv.org/html/2401.12345v1#S2', '2401.12345'],
    ['https://arxiv.org/abs/2401.12345?context=cs', '2401.12345'],
    ['https://huggingface.co/papers/2401.12345', '2401.12345'],
    ['https://hf.co/papers/2401.12345v2', '2401.12345'],
    ['arxiv.org/abs/2401.12345', '2401.12345'],
  ])('reads %j as %j', (input, id) => {
    expect(parseArxivId(input)).toEqual(accepted(id));
  });

  it.each([
    '',
    '2401',
    '2401.123',
    '2401.123456',
    '24011.2345',
    '240.12345',
    'hep-th/9901001',
    'https://arxiv.org/abs/hep-th/9901001',
    '2401.12345 2402.12345',
    '2401.12345,license:mit',
    'https://example.com/abs/2401.12345',
    'https://arxiv.org.example.com/abs/2401.12345',
    'https://arxiv.org/list/2401.12345',
    'https://huggingface.co/2401.12345',
    'https://huggingface.co.example.com/papers/2401.12345',
    'doi:10.48550/arXiv.2401.12345',
    // Full-width digits.
    `${char(0xff12)}${char(0xff14)}${char(0xff10)}${char(0xff11)}.12345`,
  ])('refuses %j', (input) => {
    expect(parseArxivId(input)).toEqual(refused);
  });
});

describe('currentRepoId', () => {
  const read = (address: string, type: RepoType, id: string, route?: string) =>
    currentRepoId(new URL(address, 'https://huggingface.co'), { type, id }, route);

  it.each<[string, RepoType, string, string | undefined, string]>([
    // An old ID and a re-cased one, on an address the ID ends.
    [
      '/api/models/openai-community/gpt2?expand[]=tags',
      'model',
      'gpt2',
      undefined,
      'openai-community/gpt2',
    ],
    [
      '/api/models/openai/whisper-large-v3-turbo?expand[]=sha',
      'model',
      'OpenAI/Whisper-Large-V3-Turbo',
      undefined,
      'openai/whisper-large-v3-turbo',
    ],
    ['/api/datasets/example-org/data', 'dataset', 'data', undefined, 'example-org/data'],
    ['/api/spaces/example-org/demo', 'space', 'example-org/Demo', undefined, 'example-org/demo'],
    // Followed by a route, with and without more segments after it.
    [
      '/api/models/openai-community/gpt2/tree/main/onnx',
      'model',
      'gpt2',
      'tree',
      'openai-community/gpt2',
    ],
    [
      '/api/datasets/example-org/data/tree/refs%2Fconvert%2Fparquet',
      'dataset',
      'data',
      'tree',
      'example-org/data',
    ],
    ['/api/models/openai-community/gpt2/scan', 'model', 'gpt2', 'scan', 'openai-community/gpt2'],
    ['/api/spaces/example-org/demo/refs', 'space', 'demo', 'refs', 'example-org/demo'],
    // File addresses, which carry a type prefix for everything but models.
    ['/openai-community/gpt2/raw/main/README.md', 'model', 'gpt2', 'raw', 'openai-community/gpt2'],
    ['/datasets/example-org/data/raw/main/README.md', 'dataset', 'data', 'raw', 'example-org/data'],
    ['/spaces/example-org/demo/raw/main/app.py', 'space', 'demo', 'raw', 'example-org/demo'],
    // Names and revisions that repeat the route.
    ['/api/models/example-org/tree/tree/main', 'model', 'tree', 'tree', 'example-org/tree'],
    ['/example-org/raw/raw/raw/raw', 'model', 'raw', 'raw', 'example-org/raw'],
  ])('reads %s for a %s asked for as %j (route %s)', (address, type, id, route, current) => {
    expect(read(address, type, id, route)).toBe(current);
  });

  it('keeps a legacy ID that was served without a redirect', () => {
    expect(read('/gpt2/resolve/main/README.md', 'model', 'gpt2', 'resolve')).toBe('gpt2');
    expect(read('/api/models/gpt2', 'model', 'gpt2')).toBe('gpt2');
  });

  it('keeps a legacy ID when the revision has the same name as the route', () => {
    expect(read('/gpt2/resolve/resolve/README.md', 'model', 'gpt2', 'resolve')).toBe('gpt2');
  });

  it.each([
    // Where /resolve/ sends a file request, and pages that are not a repository's.
    '/api/resolve-cache/models/openai-community/gpt2/607a30d783dfa663caf39e06633721c8d4cfcd7e/README.md',
    '/login',
    '/',
  ])('returns the ID as sent when the final address is %s', (address) => {
    expect(read(address, 'model', 'example-org/name', 'resolve')).toBe('example-org/name');
  });

  it.each(['/api/models/', '/api/models/a/b/c'])(
    'returns the ID as sent when %s holds no ID in its place',
    (address) => {
      expect(read(address, 'model', 'example-org/name')).toBe('example-org/name');
    },
  );
});
