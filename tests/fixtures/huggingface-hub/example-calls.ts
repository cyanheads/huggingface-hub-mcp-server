/**
 * @fileoverview One call of each tool that the stand-in for huggingface.co answers with recorded data, for the suites that run every tool.
 * @module tests/fixtures/huggingface-hub/example-calls
 */

const REPO = { repo_type: 'model', repo_id: 'example-org/example-model' };

/** Arguments by tool name. Each call uses at least one input the tool does not require, where it has one. */
export const EXAMPLE_CALLS = {
  hfhub_search_models: { query: 'whisper', language: 'Japanese', limit: 6 },
  hfhub_search_datasets: { author: 'example-org', license: 'MIT', sort: 'size' },
  hfhub_search_spaces: { sdk: 'gradio', uses_model: 'example-org/example-model' },
  hfhub_get_repo: { ...REPO, security_scan: true, evaluation_results: true },
  hfhub_read_card: { ...REPO, sections: [1] },
  hfhub_read_file: { ...REPO, path: 'onnx/config.json', max_chars: 10 },
  hfhub_read_rows: {
    repo_id: 'example-org/example-dataset',
    config: 'cola',
    split: 'train',
    limit: 2,
  },
  hfhub_list_files: { ...REPO, path: 'unet', recursive: true },
  hfhub_list_refs: { ...REPO, name_contains: 'domains' },
  hfhub_lookup_vocabulary: { repo_type: 'dataset', kind: 'license', limit: 2 },
} as const satisfies Record<string, Readonly<Record<string, unknown>>>;

/** Calls of hfhub_get_repo that read what a model does not have. */
export const RECORD_CALLS = {
  dataset: {
    repo_type: 'dataset',
    repo_id: 'example-org/example-dataset',
    dataset_structure: true,
    config: 'cola',
    config_limit: 2,
  },
  space: { repo_type: 'space', repo_id: 'example-org/example-space' },
} as const;

/** Name of a tool of this server. */
export type ToolName = keyof typeof EXAMPLE_CALLS;

/** A repository the stand-in answers for as the Hub does for a missing or private one. */
export const MISSING_REPO = { repo_type: 'model', repo_id: 'example-org/missing' };
