/**
 * @fileoverview Smoke coverage of every tool definition: it is well formed, and one call of it gives the same data on both result surfaces.
 * @module tests/smoke/definitions.smoke.test
 */

import { readdirSync } from 'node:fs';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core/tools';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getRepo } from '@/mcp-server/tools/definitions/get-repo.tool.js';
import { listFiles } from '@/mcp-server/tools/definitions/list-files.tool.js';
import { listRefs } from '@/mcp-server/tools/definitions/list-refs.tool.js';
import { lookupVocabulary } from '@/mcp-server/tools/definitions/lookup-vocabulary.tool.js';
import { readCard } from '@/mcp-server/tools/definitions/read-card.tool.js';
import { readFile } from '@/mcp-server/tools/definitions/read-file.tool.js';
import { readRows } from '@/mcp-server/tools/definitions/read-rows.tool.js';
import { searchDatasets } from '@/mcp-server/tools/definitions/search-datasets.tool.js';
import { searchModels } from '@/mcp-server/tools/definitions/search-models.tool.js';
import { searchSpaces } from '@/mcp-server/tools/definitions/search-spaces.tool.js';
import { disposeHubService, initHubService } from '@/services/huggingface-hub/hub-service.js';
import {
  EXAMPLE_CALLS,
  RECORD_CALLS,
  type ToolName,
} from '../fixtures/huggingface-hub/example-calls.js';
import '../helpers/stand-in-hub.js';
import { callTool, readMarkdown } from '../helpers/tool-harness.js';

interface Expected {
  /** Part of `structuredContent`. */
  data: Record<string, unknown>;
  /** Values that `content[]` must show, read as Markdown. */
  shown: string[];
  title: string;
  tool: AnyToolDefinition;
}

const REPO = { repo_type: 'model', repo_id: 'example-org/example-model' };
const COMMIT = '41f01f3fe87f28c78e2fbf8b568835947dd65ed9';

const TOOLS: Record<ToolName, Expected> = {
  hfhub_search_models: {
    tool: searchModels,
    title: 'Search Hub models',
    data: { appliedSort: 'downloads', appliedFilters: ['query=whisper', 'language=ja'] },
    shown: ['openai/whisper-large-v3-turbo', '134095229', 'language=ja'],
  },
  hfhub_search_datasets: {
    tool: searchDatasets,
    title: 'Search Hub datasets',
    data: { appliedSort: 'size', appliedFilters: ['author=example-org', 'license=mit'] },
    shown: ['example-org/multitask-questions', 'Salesforce/wikitext', 'license=mit'],
  },
  hfhub_search_spaces: {
    tool: searchSpaces,
    title: 'Search Hub Spaces',
    data: {
      appliedSort: 'likes',
      appliedFilters: ['sdk=gradio', 'uses_model=example-org/example-model'],
    },
    shown: ['example-org/drawing-demo', 'sdk=gradio'],
  },
  hfhub_get_repo: {
    tool: getRepo,
    title: 'Get Hub repository',
    data: {
      ...REPO,
      gated: 'manual',
      licenses: ['llama3.1'],
      security_scan: {
        scan_complete: true,
        flagged_files: [{ path: 'pytorch_model.bin', level: 'unsafe' }],
      },
      evaluation_results: { total_count: 3 },
    },
    shown: [
      'example-org/example-model',
      'llama3.1',
      'manual',
      'pytorch_model.bin',
      'unsafe',
      'Idavidrein/gpqa',
      'swe_bench_%_resolved',
    ],
  },
  hfhub_read_card: {
    tool: readCard,
    title: 'Read repository card',
    data: {
      ...REPO,
      card_found: true,
      commit: COMMIT,
      sections: [{ index: 1, kind: 'text', offset: 128 }],
    },
    shown: [
      COMMIT,
      '128',
      'Check out the configuration reference at https://huggingface.co/docs/hub/spaces-config-reference',
    ],
  },
  hfhub_read_file: {
    tool: readFile,
    title: 'Read repository file',
    data: {
      ...REPO,
      path: 'onnx/config.json',
      commit: COMMIT,
      text: '{\n  "model',
      next_offset: 10,
    },
    shown: [COMMIT, 'onnx/config.json', '{\n  "model'],
  },
  hfhub_read_rows: {
    tool: readRows,
    title: 'Read dataset rows',
    data: {
      repo_id: 'example-org/example-dataset',
      config: 'cola',
      split: 'train',
      partial: false,
      offset: 0,
      total_count: 1_319,
      next_offset: 2,
      truncated: true,
      columns: ['question', 'answer'],
    },
    shown: ['example-org/example-dataset', 'cola', 'train', '1319', '#### 18'],
  },
  hfhub_list_files: {
    tool: listFiles,
    title: 'List repository files',
    data: { ...REPO, path: 'unet', folder_bytes: 7 },
    shown: [
      'https://huggingface.co/example-org/example-model/resolve/main/',
      'unet/diffusion_model.safetensors',
      '6938078334 bytes',
      '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
      'a4e26e69370f72c43e5b5f53879919c86bcd6822',
    ],
  },
  hfhub_list_refs: {
    tool: listRefs,
    title: 'List repository refs',
    data: {
      ...REPO,
      totalCount: 1,
      refs: [
        {
          kind: 'branch',
          name: 'all_domains',
          revision: 'all_domains',
          commit: '92cebbbeb6fc3380542237685e65e865e20fb0cc',
        },
      ],
    },
    shown: ['all_domains', '92cebbbeb6fc3380542237685e65e865e20fb0cc'],
  },
  hfhub_lookup_vocabulary: {
    tool: lookupVocabulary,
    title: 'Look up Hub tag values',
    data: {
      repo_type: 'dataset',
      kind: 'license',
      filter_input: 'license',
      totalCount: 3,
      entries: [
        { value: 'apache-2.0', label: 'apache-2.0', tag: 'license:apache-2.0' },
        { value: 'mit', label: 'mit', tag: 'license:mit' },
      ],
    },
    shown: ['license:apache-2.0', 'license:mit'],
  },
};

beforeEach(() => initHubService({ mcpServerVersion: '0.0.0-test' } as AppConfig));
afterEach(() => disposeHubService());

describe('the set of tools', () => {
  it('has one definition file for each', () => {
    const folder = new URL('../../src/mcp-server/tools/definitions/', import.meta.url);
    const files = readdirSync(folder).filter((name) => name.endsWith('.tool.ts'));
    const expected = Object.keys(TOOLS).map(
      (name) => `${name.replace('hfhub_', '').replaceAll('_', '-')}.tool.ts`,
    );
    expect(files.sort()).toEqual(expected.sort());
  });

  it('passes the definition linter without a warning', () => {
    const report = validateDefinitions({ tools: Object.values(TOOLS).map(({ tool }) => tool) });
    expect([...report.errors, ...report.warnings]).toEqual([]);
  });
});

describe.each(Object.entries(TOOLS) as [ToolName, Expected][])('%s', (name, expected) => {
  const { data, shown, title, tool } = expected;

  it('has the name, title, and hints of the design', () => {
    expect(tool).toMatchObject({
      name,
      title,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    });
  });

  it('gives the same data on both surfaces', async () => {
    const result = await callTool(tool, EXAMPLE_CALLS[name]);
    expect(result.data).toMatchObject(data);
    const text = result.blocks
      .flatMap(readMarkdown)
      .flatMap((line) => [line.text, ...Object.values(line.fields), ...line.codes])
      .join('\n');
    for (const value of shown) expect(text).toContain(value);
  });
});

describe('hfhub_get_repo, on what a model does not have', () => {
  it('reads the structure of a dataset from the dataset viewer', async () => {
    const { blocks, data } = await callTool(getRepo, RECORD_CALLS.dataset);
    expect(data).toMatchObject({
      truncated: true,
      dataset_structure: { total_count: 3, row_count: 443_753 },
      config_details: { name: 'cola', class_labels: [{ names: ['unacceptable', 'acceptable'] }] },
    });
    expect(data.dataset_structure?.configurations).toHaveLength(2);
    expect(blocks[0]).toContain('0: unacceptable; 1: acceptable');
  });

  it('reads the hardware of a Space', async () => {
    const { blocks, data } = await callTool(getRepo, RECORD_CALLS.space);
    expect(data).toMatchObject({
      hardware_details: { label: 'ZeroGPU', usd_per_minute: 0 },
      sleep_after_seconds: 172_800,
    });
    expect(blocks[0]).toContain('**Hardware label:** ZeroGPU');
  });
});
