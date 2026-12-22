/**
 * @fileoverview Tests for the Hub response schemas: what is required, what a null or a missing key reads as, and which shapes fail.
 * @module tests/services/huggingface-hub/schemas.test
 */

import { describe, expect, it } from 'vitest';
import {
  DatasetRecordSchema,
  DatasetSchema,
  FolderSizeSchema,
  ModelRecordSchema,
  ModelSchema,
  RefsSchema,
  SecurityScanSchema,
  SpaceRecordSchema,
  SpaceSchema,
  TagSchema,
  TreeSchema,
  UnprivilegedTokenSchema,
} from '@/services/huggingface-hub/schemas.js';
import recordDatasetNoCard from '../../fixtures/huggingface-hub/record-dataset-no-card.json' with {
  type: 'json',
};
import recordModel from '../../fixtures/huggingface-hub/record-model.json' with { type: 'json' };
import recordSpace from '../../fixtures/huggingface-hub/record-space.json' with { type: 'json' };
import refs from '../../fixtures/huggingface-hub/refs.json' with { type: 'json' };
import scanFlagged from '../../fixtures/huggingface-hub/scan-flagged.json' with { type: 'json' };
import searchDatasets from '../../fixtures/huggingface-hub/search-datasets.json' with {
  type: 'json',
};
import searchModels from '../../fixtures/huggingface-hub/search-models.json' with { type: 'json' };
import searchSpaces from '../../fixtures/huggingface-hub/search-spaces.json' with { type: 'json' };
import tree from '../../fixtures/huggingface-hub/tree.json' with { type: 'json' };
import treeLastCommits from '../../fixtures/huggingface-hub/tree-last-commits.json' with {
  type: 'json',
};
import vocabularyDatasets from '../../fixtures/huggingface-hub/vocabulary-datasets.json' with {
  type: 'json',
};
import vocabularyModels from '../../fixtures/huggingface-hub/vocabulary-models.json' with {
  type: 'json',
};

/** The schemas that read a repository, by name. */
const REPO_SCHEMAS = [
  ['ModelSchema', ModelSchema],
  ['DatasetSchema', DatasetSchema],
  ['SpaceSchema', SpaceSchema],
  ['ModelRecordSchema', ModelRecordSchema],
  ['DatasetRecordSchema', DatasetRecordSchema],
  ['SpaceRecordSchema', SpaceRecordSchema],
] as const;

describe.each(REPO_SCHEMAS)('%s', (_name, schema) => {
  it('requires only id', () => {
    const parsed = schema.parse({ id: 'example-org/name' });
    expect(Object.entries(parsed).filter(([, value]) => value !== undefined)).toEqual([
      ['id', 'example-org/name'],
    ]);
  });

  it.each([
    ['is missing', {}],
    ['is null', { id: null }],
    ['is a number', { id: 7 }],
  ])('fails when id %s', (_case, repo) => {
    expect(schema.safeParse(repo).success).toBe(false);
  });

  it('reads a null as absent', () => {
    const parsed = schema.parse({
      id: 'example-org/name',
      private: null,
      likes: null,
      trendingScore: null,
      createdAt: null,
      lastModified: null,
      tags: null,
      gated: null,
      downloads: null,
      downloadsAllTime: null,
      pipeline_tag: null,
      safetensors: null,
      gguf: null,
      baseModels: null,
      childrenModelCount: null,
      description: null,
      mainSize: null,
      sdk: null,
      runtime: null,
      models: null,
      datasets: null,
      disabled: null,
      sha: null,
      usedStorage: null,
    });
    expect(Object.values(parsed).filter((value) => value !== undefined)).toEqual([
      'example-org/name',
    ]);
  });

  it('drops keys it does not know', () => {
    const parsed = schema.parse({ _id: '0', id: 'example-org/name', author: 'example-org' });
    expect(parsed).not.toHaveProperty('_id');
    expect(parsed).not.toHaveProperty('author');
  });

  it.each([true, false])('keeps private: %s', (isPrivate) => {
    expect(schema.parse({ id: 'example-org/name', private: isPrivate }).private).toBe(isPrivate);
  });

  it('keeps a missing private flag missing, not false', () => {
    expect(schema.parse({ id: 'example-org/name' }).private).toBeUndefined();
  });

  it.each([
    ['likes', '12'],
    ['tags', 'license:mit'],
    ['tags', [null]],
    ['private', 'false'],
    ['createdAt', 0],
  ])('fails when %s is %j', (key, value) => {
    expect(schema.safeParse({ id: 'example-org/name', [key]: value }).success).toBe(false);
  });
});

describe('gated', () => {
  it.each([false, 'auto', 'manual'])('keeps %j on models and datasets', (gated) => {
    expect(ModelSchema.parse({ id: 'a/b', gated }).gated).toBe(gated);
    expect(DatasetSchema.parse({ id: 'a/b', gated }).gated).toBe(gated);
  });
});

describe('nested model fields', () => {
  it('reads each part of a partly filled block on its own', () => {
    const model = ModelRecordSchema.parse({
      id: 'a/b',
      safetensors: { total: 5, parameters: null },
      gguf: { architecture: 'llama', chat_template: '{{ messages }}' },
      baseModels: { relation: null, models: [{ _id: '0', id: 'a/base' }] },
    });
    expect(model.safetensors?.total).toBe(5);
    expect(model.safetensors?.parameters).toBeUndefined();
    expect(model.gguf).toEqual({ architecture: 'llama' });
    expect(model.baseModels?.relation).toBeUndefined();
    expect(model.baseModels?.models).toEqual([{ id: 'a/base' }]);
  });
});

describe('Space runtime', () => {
  it('reads hardware that is null while a Space is down as absent', () => {
    const space = SpaceSchema.parse({
      id: 'a/b',
      runtime: { stage: 'PAUSED', hardware: { current: null, requested: null }, domains: null },
    });
    expect(space.runtime?.stage).toBe('PAUSED');
    expect(space.runtime?.hardware?.requested).toBeUndefined();
    expect(space.runtime?.domains).toBeUndefined();
  });

  it('keeps a stage it has never seen', () => {
    expect(SpaceSchema.parse({ id: 'a/b', runtime: { stage: 'MOVING' } }).runtime?.stage).toBe(
      'MOVING',
    );
  });
});

describe('cardData', () => {
  it.each([
    ['an object', { license: ['mit'], nested: { deep: [1, null, false] } }],
    ['a string', 'license: mit'],
    ['a list', ['mit']],
    ['a number', 7],
    ['null', null],
  ])('passes %s through unread', (_case, cardData) => {
    expect(ModelRecordSchema.parse({ id: 'a/b', cardData }).cardData).toEqual(cardData);
    expect(DatasetRecordSchema.parse({ id: 'a/b', cardData }).cardData).toEqual(cardData);
    expect(SpaceSchema.parse({ id: 'a/b', cardData }).cardData).toEqual(cardData);
  });
});

describe('SecurityScanSchema', () => {
  it('reads a flagged scan', () => {
    expect(SecurityScanSchema.parse(scanFlagged)).toEqual({
      scansDone: true,
      filesWithIssues: [{ path: 'pytorch_model.bin', level: 'unsafe' }],
    });
  });

  it.each([
    ['the file list', { scansDone: true }],
    ['the completion flag', { filesWithIssues: [] }],
    ['a level', { scansDone: true, filesWithIssues: [{ path: 'a.bin' }] }],
    ['everything', {}],
  ])('fails without %s, so it never reads as a clean scan', (_case, scan) => {
    expect(SecurityScanSchema.safeParse(scan).success).toBe(false);
  });
});

describe('TreeSchema', () => {
  it('reads files, folders, and LFS entries', () => {
    expect(TreeSchema.parse(tree).map(({ type, path, lfs }) => [type, path, lfs?.oid])).toEqual([
      ['directory', 'scheduler', undefined],
      ['directory', 'unet', undefined],
      ['file', '.gitattributes', undefined],
      ['file', 'LICENSE.md', undefined],
      ['file', 'pipeline.png', undefined],
      [
        'file',
        'unet/diffusion_model.safetensors',
        '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
      ],
    ]);
  });

  it('reads the last commit of each entry', () => {
    expect(TreeSchema.parse(treeLastCommits)[1]?.lastCommit).toEqual({
      id: '41f01f3fe87f28c78e2fbf8b568835947dd65ed9',
      title: 'Update README.md (#18)',
      date: '2024-10-04T14:51:11.000Z',
    });
  });

  it('reads an entry with only its type and path, and an empty folder', () => {
    expect(TreeSchema.parse([{ type: 'file', path: 'a', size: null, lfs: null }])[0]).toMatchObject(
      { type: 'file', path: 'a' },
    );
    expect(TreeSchema.parse([])).toEqual([]);
  });

  it.each([
    ['path', [{ type: 'file', size: 1 }]],
    ['type', [{ path: 'a', size: 1 }]],
  ])('fails without %s', (_case, entries) => {
    expect(TreeSchema.safeParse(entries).success).toBe(false);
  });
});

describe('RefsSchema', () => {
  it('keeps branches, tags, and conversions, and drops pull requests', () => {
    const parsed = RefsSchema.parse(refs);
    expect(Object.keys(parsed).sort()).toEqual(['branches', 'converts', 'tags']);
    expect(parsed.branches).toHaveLength(3);
    expect(parsed.tags).toHaveLength(2);
    expect(parsed.converts).toEqual([
      {
        name: 'parquet',
        ref: 'refs/convert/parquet',
        targetCommit: 'd444460ff46a21b96ed31d03254d032d8fd2ce7c',
      },
    ]);
  });

  it.each(['name', 'ref', 'targetCommit'])('fails when a ref lacks %s', (key) => {
    const ref: Record<string, string> = { name: 'main', ref: 'refs/heads/main', targetCommit: '0' };
    delete ref[key];
    expect(RefsSchema.safeParse({ branches: [ref] }).success).toBe(false);
  });
});

describe('FolderSizeSchema', () => {
  it('reads the size and requires it', () => {
    expect(FolderSizeSchema.parse({ path: '/', size: 955_890_946 })).toEqual({ size: 955_890_946 });
    expect(FolderSizeSchema.safeParse({ path: '/' }).success).toBe(false);
  });
});

describe('TagSchema', () => {
  it('keeps the task family where the Hub sends one', () => {
    expect(TagSchema.parse(vocabularyModels.pipeline_tag[0])).toEqual({
      id: 'text-classification',
      label: 'Text Classification',
      subType: 'nlp',
    });
    const library = TagSchema.parse(vocabularyModels.library[0]);
    expect([library.id, library.label, library.subType]).toEqual(['pytorch', 'PyTorch', undefined]);
  });

  it('keeps the spaces the Hub publishes inside a value', () => {
    expect(TagSchema.parse(vocabularyModels.license[5]).id).toBe('license: apache-2.0');
  });

  it('reads every entry of both vocabularies', () => {
    for (const vocabulary of [vocabularyModels, vocabularyDatasets]) {
      for (const entries of Object.values(vocabulary)) {
        expect(TagSchema.array().safeParse(entries).success).toBe(true);
      }
    }
  });
});

describe('UnprivilegedTokenSchema', () => {
  const admits = (accessToken: unknown): boolean =>
    UnprivilegedTokenSchema.safeParse({
      type: 'user',
      name: 'example-user',
      auth: { type: 'access_token', accessToken },
    }).success;
  const label = { displayName: 'mcp', createdAt: '2026-01-01T00:00:00.000Z' };

  it('admits a fine-grained token with an empty scope', () => {
    expect(admits({ ...label, role: 'fineGrained', fineGrained: { scoped: [] } })).toBe(true);
  });

  it.each([
    ['a read token', { ...label, role: 'read' }],
    ['a write token', { ...label, role: 'write' }],
    ['a read token with an empty scope', { ...label, role: 'read', fineGrained: { scoped: [] } }],
    [
      'a fine-grained token scoped to an account',
      {
        ...label,
        role: 'fineGrained',
        fineGrained: {
          scoped: [
            {
              entity: { _id: '000000000000000000000001', type: 'user', name: 'example-user' },
              permissions: ['repo.content.read'],
            },
          ],
        },
      },
    ],
    [
      'a scope entry of a shape it does not know',
      { ...label, role: 'fineGrained', fineGrained: { scoped: [null] } },
    ],
    ['a fine-grained token without its scope', { ...label, role: 'fineGrained', fineGrained: {} }],
    ['a fine-grained token without details', { ...label, role: 'fineGrained' }],
    [
      'a scope that is not a list',
      { ...label, role: 'fineGrained', fineGrained: { scoped: null } },
    ],
    ['an unknown role', { ...label, role: 'god' }],
    ['nothing', undefined],
  ])('refuses %s', (_case, accessToken) => {
    expect(admits(accessToken)).toBe(false);
  });

  it.each([
    ['an OAuth login', { auth: { type: 'oauth' } }],
    ['an error body', { error: 'Invalid username or password.' }],
    ['null', null],
    ['text', 'ok'],
  ])('refuses %s', (_case, answer) => {
    expect(UnprivilegedTokenSchema.safeParse(answer).success).toBe(false);
  });
});

describe('recorded responses', () => {
  it('reads every search page and record', () => {
    expect(ModelSchema.array().parse(searchModels)).toHaveLength(6);
    expect(DatasetSchema.array().parse(searchDatasets)).toHaveLength(4);
    expect(SpaceSchema.array().parse(searchSpaces)).toHaveLength(3);
    expect(ModelRecordSchema.parse(recordModel).sha).toBe(
      '0e9e39f249a16976918f6564b8830bc894c89659',
    );
    expect(SpaceRecordSchema.parse(recordSpace).usedStorage).toBe(5_453_930);
    expect(DatasetRecordSchema.parse(recordDatasetNoCard).cardData).toBeUndefined();
  });
});
