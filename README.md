<div align="center">
  <h1>@cyanheads/huggingface-hub-mcp-server</h1>
  <p><b>Search Hugging Face models, datasets, and Spaces; check licenses and model lineage; read repository metadata, cards, files, and dataset rows via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.4-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/huggingface-hub-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/huggingface-hub-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/huggingface-hub-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/huggingface-hub-mcp-server/releases/latest/download/huggingface-hub-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22huggingface-hub-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fhuggingface-hub-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://huggingface-hub.caseyjhand.com/mcp](https://huggingface-hub.caseyjhand.com/mcp)

</div>

---

## Overview

Look up any public model, dataset, or Space on the Hugging Face Hub. Trace a model's license through its base models, find a GGUF copy under 8 GB, or see which files changed between two revisions. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `hfhub_search_models` | Find models by task, language, license, size, base model, training data, paper, or the hosted API that serves them |
| `hfhub_search_datasets` | Find datasets by task, language, license, row count, kind of data, file format, or paper |
| `hfhub_search_spaces` | Find Spaces (hosted demo apps) by author, SDK tag, other tags, or the model or dataset they use |
| `hfhub_get_repo` | Get a repository's license, size, base models, downloads, and current commit, with its security scan, benchmark scores, or a dataset's structure on request |
| `hfhub_read_card` | Read a model card or other README, whole or by section |
| `hfhub_read_file` | Read a license, config, source, or LFS text file at any branch, tag, or commit |
| `hfhub_read_rows` | Read, full-text search, or filter rows of a public dataset through the Hub's dataset viewer |
| `hfhub_list_files` | List files with their sizes and hashes at any branch, tag, or commit |
| `hfhub_list_refs` | List branches, tags, and copies the Hub converted, such as Parquet versions of datasets |
| `hfhub_lookup_vocabulary` | Look up the exact task, library, license, and language values that the searches take |

Ships the [`huggingface-hub-guide`](./skills/huggingface-hub-guide/SKILL.md) agent skill (`skill://huggingface-hub-guide/SKILL.md`): steps for license checks, choosing a weight file, comparing revisions, and copying a Space.

## Capability reference

Several tools share these inputs and limits:

- `repo_type` (`model`, `dataset`, or `space`) and `repo_id` name a repository. The ID is `namespace/name` or its huggingface.co address, and a former ID resolves to the current one
- `revision` is a branch, tag, or commit hash, `main` by default. Record, card, and file reads return a `commit`; pass it as `revision` to stay on that version
- `query` matches words in repository IDs and skips card text. A query without a letter or digit gives `invalid_query`. Dataset and Space searches ignore Latin accents. Filters combine with AND
- `author` takes a case-sensitive namespace or a Hub profile address. A repository ID belongs in `query`. A malformed author gives `invalid_author`, and an empty filter such as `license:` gives `invalid_filter`
- `limit` sets the rows per page. Send `next_cursor` back as `cursor` with the same arguments. A full search page can lead to an empty final page
- On refs and vocabularies, `name_contains` accepts punctuation. A filter that leaves nothing after removing accents and spaces gives `invalid_name_filter`
- Private repositories are never returned. A gated one gives its record, README, and file list, but its other files, dataset rows, branches, and tags fail with `repo_gated`

### `hfhub_search_models` <sub>tool</sub>

- Filters: `author`, `task`, `library`, `language`, `license`, `trained_on_dataset`, `arxiv_id`, `min_parameters`, `max_parameters`, `gated`, and up to 10 `tags`
- `library` matches a library tag. A model can have several, while the row reports its primary library
- `base_model` finds the models derived from one, and `base_model_relation` keeps one kind: `adapter`, `drafter`, `finetune`, `merge`, or `quantized`
- `inference_provider` keeps models that a hosted API serves now: a name such as `deepinfra`, several joined by commas, or `all`. Rows name them in `live_providers`
- `sort` is `downloads` (default), `likes`, `trending`, `created`, or `modified`; `limit` is 25 by default, at most 1,000
- GGUF-only repositories have no `parameter_count`, and the Hub judges their size by one file, so the parameter filters can misplace them
- Apache-licensed speech recognition for Japanese, up to a billion parameters: `{ "task": "automatic-speech-recognition", "language": "Japanese", "license": "apache-2.0", "max_parameters": 1000000000 }`
- GGUF copies of Qwen3 8B: `{ "base_model": "Qwen/Qwen3-8B", "base_model_relation": "quantized", "tags": ["gguf"] }`

---

### `hfhub_search_datasets` <sub>tool</sub>

- Filters: `author`, `task`, `language`, `license`, `modality`, `format`, `arxiv_id`, `gated`, `size_category` (a row-count bucket such as `1M<n<10M`), and up to 10 `tags`
- `sort` is `downloads` (default), `likes`, `trending`, `created`, `modified`, or `size` (bytes); `limit` is 10 by default, at most 1,000
- Rows carry a README excerpt, tasks, licenses, row-count bucket, size in bytes, formats, the first 10 languages, and downloads
- The tag `benchmark:official` finds benchmarks with a leaderboard, which `hfhub_get_repo` can read
- Question answering in Parquet, Japanese included: `{ "task": "question-answering", "language": "Japanese", "format": "parquet" }`

---

### `hfhub_search_spaces` <sub>tool</sub>

- Filters: `author`, `sdk` (`gradio`, `docker`, `static`, `streamlit`), `uses_model`, `uses_dataset`, and up to 10 `tags`. The tag `mcp-server` finds Spaces that expose an MCP server
- `sort` is `likes` (default), `trending`, `created`, or `modified`; `limit` is 25 by default, at most 1,000
- Rows carry the title, configured SDK, running state, license, the first 10 linked models and datasets, and likes. The SDK tag can differ from the configured SDK. Check each row when choosing a Space to copy. The Hub has no license filter for Spaces
- The Hub links at most the first 200 models and 200 datasets of a Space's card, so `uses_model` and `uses_dataset` miss a repository listed after them

---

### `hfhub_get_repo` <sub>tool</sub>

- Every record has the declared license, main branch `commit`, papers, tags, and likes; models and datasets add gating and downloads
- The Hub's `stored_bytes_all_revisions` figure can omit regular Git files or exceed one revision's size. For one revision use `folder_bytes` from `hfhub_list_files` at the root
- Models add parameter counts, `base_models`, training datasets, counts of derived models, `inference_providers`, and the `newer_version` an author names
- Datasets add row-count bucket, size, and formats. Spaces add SDK version, entry file, running state, runtime error (`runtime_error`), mounted `volumes`, app URL, and hardware with its specifications, price per minute, sleep time, and replicas
- To inspect the build a Space reports, pass `runtime_commit` as `revision` when available. The record's card metadata describes main
- `dataset_structure: true` adds a dataset's configurations, splits, and row counts, and `config` the columns of one configuration with their types and class labels. Both come from the Hub's dataset viewer, which refuses gated datasets and counts only a part of the largest ones
- Configurations can share rows, so aggregate `row_count` and `estimated_row_count` can double-count them. Quote a named configuration's count to avoid double-counting. Page through counted, failed, and pending configurations together by passing `dataset_structure.next_offset` as `config_offset` (`config_limit` defaults to 25)
- Languages, linked models, linked datasets, configuration `columns`, `class_labels`, and class label `names` show their first 50 values unless `full_lists` is true
- A converted copy can declare a different license than its base model, so open the `base_models` too
- `security_scan: true` lists the files that the Hub's malware and pickle scanners flagged. An empty list does not mean there are no pickle files
- `evaluation_results: true` adds a model's scores or a dataset's leaderboard. `leaderboard_task` selects a task. Pass the section's `next_offset` as `evaluation_offset` for the next page (`evaluation_limit` defaults to 25)
- Offsets are positions in the latest list. Tied leaderboard scores can change order between reads. To compare across pages in one response, omit the offset, set `evaluation_limit` to the section's `total_count`, and check for a new `next_offset`
- A model score's `benchmark_revision` is the dataset revision the submitter specified. Use it as `revision` with the score's `benchmark` as the dataset ID

---

### `hfhub_read_card` <sub>tool</sub>

- A README of up to 24,000 bytes comes back whole. A longer one comes back as a numbered outline. Pass any selection of its numbers in `sections` to get each section once in document order. Section 0 is the metadata block
- Each section has an `offset`, from which `hfhub_read_file` can read a very long one in parts
- `card_found: false` means the repository has no README

---

### `hfhub_read_file` <sub>tool</sub>

- Takes a `path`, an `offset`, and `max_chars` (default 24,000, no upper limit). `next_offset` is present while text remains
- Reads UTF-8 text files up to 16 MiB, including text files stored in Git LFS (resolved via `/resolve/`). Binary files fail with `not_text`, LFS files over 16 MiB fail with `file_too_large` without downloading, and streamed responses past 16 MiB fail as `ServiceUnavailable`

---

### `hfhub_read_rows` <sub>tool</sub>

- Reads, full-text searches (`query`), or filters (`where`, such as `"category"='closed_qa'` or `"label"=1`) rows of a public dataset through the keyless dataset viewer. `query` and `where` cannot be combined (`conflicting_filters`), and gated datasets fail with `repo_gated`
- Omit `config` or `split` when the dataset has only one; otherwise pass exact case-sensitive names from `hfhub_get_repo` with `dataset_structure: true`
- `columns` keeps named columns; `offset` (default 0) and `limit` (default 5, maximum 100) page via `next_offset`; `max_cell_chars` (default 2,000, no upper limit) sizes long text or JSON cells while keeping signed image and audio `cached-assets` URLs whole (those URLs expire after about 1 hour)
- Reports upstream viewer truncation in `truncated_cells` and local `max_cell_chars` cuts in `cut_cells` with `original_chars`. If a search or filter index is still loading (`viewer_index_loading`), calling without `query` or `where` browses rows immediately

---

### `hfhub_list_files` <sub>tool</sub>

- Lists the folder at `path` (default the root), or everything below it with `recursive: true`; `limit` is 25 by default, at most 1,000
- Entries have a size, a `git_oid`, and for LFS files a `sha256`, which the Hub hides in gated repositories. The first page adds the total, `folder_bytes`
- To see what changed between two revisions, list the same folder at each and compare: an equal `git_oid` means equal content
- `include_last_commit: true` adds the commit that last changed each entry and lowers the page maximum to 100

---

### `hfhub_list_refs` <sub>tool</sub>

- Each ref has a `kind` (`branch`, `tag`, or `convert`), its `commit`, and the `revision` to pass to other tools. Pull request refs are left out
- `name_contains` filters by words in the name. `limit` is 25 by default with no maximum, and `totalCount` is exact

---

### `hfhub_lookup_vocabulary` <sub>tool</sub>

- `repo_type` is `model` or `dataset`. `kind` is `task`, `library`, `license`, `language`, or `other`, and for datasets also `subtask`, `modality`, `format`, or `size_category`
- Entries have the `value` to search with, and `filter_input` names the search input that takes it. `name_contains` narrows the list: `Japanese` finds `ja`
- `limit` is 25 by default with no maximum. The Hub's lists are incomplete, so a value missing here, a library above all, can still be in use

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Hugging Face-specific:

- Read-only: it writes nothing to the Hub, runs no models, and downloads no weights
- Filters take plain wording: `question answering` is read as `question-answering`, and `Japanese` as `ja`. A value the Hub does not list is searched as written
- A search that finds nothing says when the Hub spells an author, model, or dataset differently, or has no public record of it
- Searches, dataset row pages, and file lists are cached for 60 seconds, records, dataset structure, and files for 5 minutes, and vocabulary lists and Space hardware prices for 24 hours. Transient failures are retried once; dataset viewer `/search` and `/filter` queries run a single 25-second attempt

Agent-friendly output:

- Licenses, tags, and cards are shown as their authors declared them, and can be missing or wrong. Benchmark scores can come from anyone, so each one carries the submitter's notes and source when given
- Searches report no total, because the Hub gives none. `appliedFilters` shows each filter as it was sent
- Failures carry a recovery hint and a typed `reason`, such as `repo_not_found`, `revision_not_found`, or `rate_limited` with `retryAfter`
- Card and file text comes in code fences, labeled as written by the repository's authors

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http huggingface-hub-mcp-server https://huggingface-hub.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add huggingface-hub-mcp-server -- npx -y @cyanheads/huggingface-hub-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "huggingface-hub-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/huggingface-hub-mcp-server"]
    }
  }
}
```

An optional [`HF_TOKEN`](#hf_token) doubles the request quota for searches and record reads. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `HF_TOKEN` | Hugging Face token for a higher request quota. Only a fine-grained token with no permissions is used. See [HF_TOKEN](#hf_token). | none |
| `HFHUB_CLAMP_LIMITS` | Lower a `limit` above its maximum to the maximum, with a notice. Set to `false` to reject it. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### HF_TOKEN

Every tool works without a token, and a token never opens private or gated content. It only raises the quota for searches and record reads.

[Create a token](https://huggingface.co/settings/tokens) of the **fine-grained** type, grant it **no permissions**, and pass it with `-e HF_TOKEN=your-token` or an `env` entry. Any other token is ignored, with one warning in the log, because a token that can read private repositories would share that access with every caller.

The server asks the Hub what the token can do on first use, and again every 10 minutes while in use. A permission added later can go unnoticed for that long, so create a separate token for this server and leave it unchanged. Apart from that check, only searches and record reads carry the token.

### Rate limits

The Hub counts requests in 5-minute windows, per IP address or, with a token, per account. The server stays below those quotas with limits of its own, which all callers of one process share:

| Requests | Per 30 seconds | Per 5 minutes | Max concurrent |
|:---|:---|:---|:---|
| API, sent without a token | 60 | 480 | 4 |
| API, with an accepted token (searches and records) | 120 | 960 | 4 |
| Cards and files | 300 | 2,900 | 4 |
| Dataset viewer (`dataset_structure`, `config`, and `hfhub_read_rows` `/rows`) | 60 | 480 | 4 |
| Dataset viewer queries (`dataset-viewer-query`: `hfhub_read_rows` `/search` and `/filter`, single 25 s attempt) | 60 | 480 | 2 |

The dataset viewer is a separate host, `datasets-server.huggingface.co`, that publishes no quota. It never receives `HF_TOKEN`.

A call that would wait more than 10 seconds for a slot fails with `rate_limited` and a `retryAfter` in seconds. When only an extra part of a record has to wait, such as its dataset structure, the record is returned without it and `notice` says so.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/huggingface-hub-mcp-server.git
  cd huggingface-hub-mcp-server && bun install
  cp .env.example .env   # optionally set HF_TOKEN
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/huggingface-hub-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/huggingface-hub-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/huggingface-hub-mcp-server:latest"]`. To build locally, `docker build -t huggingface-hub-mcp-server .`; OpenTelemetry peer dependencies are installed by default, and `--build-arg OTEL_ENABLED=false` omits them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: server instructions, tool registration, service setup and teardown. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) plus shared input, cursor, limit, notice, and render helpers. |
| `src/services/huggingface-hub` | Hub service: requests and pacing, cache, `HF_TOKEN` check, identifier parsing, normalization, card and file text. |
| `tests/` | Unit, tool, integration, smoke, and fuzz tests. |
| `docs/design.md` | Tool surface design, upstream behavior, and decisions. |
| `skills/huggingface-hub-guide/` | Published guide to multi-step tasks, also served over MCP. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches. The one exception is `readOptional`, for an optional extra read whose failure must not cost the answer.
- Use `ctx.log` for logging. Hub responses are cached process-wide in the service, not in `ctx.state`.
- Register new tools in the `tools` array in `src/index.ts`
- Every Hub request goes through `src/services/huggingface-hub/http.ts`: validate raw, normalize to a domain type, return the output schema, and never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details. What you find on the Hub keeps the license its author gave it.

This project is not affiliated with or endorsed by Hugging Face.
