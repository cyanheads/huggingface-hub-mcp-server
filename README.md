<div align="center">
  <h1>@cyanheads/huggingface-hub-mcp-server</h1>
  <p><b>Search Hugging Face models, datasets, and Spaces; check licenses and model lineage; read repository metadata, cards, and files via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/huggingface-hub-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/huggingface-hub-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/huggingface-hub-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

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

Models, datasets, and Spaces (hosted demo apps) from the Hugging Face Hub. Search them, read a repository's record and README, list its files, branches, and tags, and read its text files at a chosen commit, for example to check a model's license and base model before using it, or to find the demos built on a dataset. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above, with no API key. Ships the [`huggingface-hub-guide`](./skills/huggingface-hub-guide/SKILL.md) agent skill (`skill://huggingface-hub-guide/SKILL.md`), which MCP clients read for tasks that span several calls: checking a license across a model's lineage, choosing a weight file, comparing revisions, finding files that run code on load, or copying a Space.

The server reads public repositories only. It writes nothing, runs no inference, and does not download weights. It is not affiliated with Hugging Face.

### Tools

| Tool | Description |
|:---|:---|
| `hfhub_search_models` | Search public models by task, library, language, license, lineage, paper, parameter count, gating, or the hosted API that serves them |
| `hfhub_search_datasets` | Search public datasets by task, language, license, row-count bucket, modality, file format, paper, or gating |
| `hfhub_search_spaces` | Search public Spaces by SDK, author, tag, or the model or dataset they use |
| `hfhub_get_repo` | Read one repository's record: license, gating, current commit, size, lineage, tags, and, on request, a security scan and benchmark scores |
| `hfhub_read_card` | Read a repository's README, whole or by numbered section |
| `hfhub_read_file` | Read one text file at a revision, whole or in parts |
| `hfhub_list_files` | List a folder or the whole tree at a revision, with sizes, git object IDs, and hashes |
| `hfhub_list_refs` | List a repository's branches, tags, and converted copies |
| `hfhub_lookup_vocabulary` | Look up the tag values that the model and dataset search filters take |

## Capability reference

### `hfhub_search_models` <sub>tool</sub>

- `query` matches words in repository IDs. Filters: `author`, `task`, `library`, `language`, `license`, `base_model` with an optional `base_model_relation` (`adapter`, `drafter`, `finetune`, `merge`, `quantized`), `trained_on_dataset`, `arxiv_id`, `min_parameters` / `max_parameters`, `gated`, `inference_provider`, and up to 10 `tags`
- `inference_provider` keeps models that a hosted API serves now: one name, several joined by commas, or `all`. Rows list each model's `live_providers`. Providers change without a new commit, and the filter can lag behind the rows.
- `sort`: `downloads` (default), `likes`, `trending`, `created`, or `modified`. 25 models per page by default, at most 1,000; pass `next_cursor` back as `cursor`.
- Rows carry task, library, declared licenses, gating, parameter count, base models, downloads, and likes. `parameter_count` is absent for repositories without safetensors files, GGUF ones included, and the parameter filters judge a GGUF repository by one of its files.

---

### `hfhub_search_datasets` <sub>tool</sub>

- `query` matches words in repository IDs. Filters: `author`, `task`, `language`, `license`, `size_category` (a row-count bucket), `modality`, `format`, `arxiv_id`, `gated`, and up to 10 `tags`
- `sort`: `downloads` (default), `likes`, `trending`, `created`, `modified`, or `size` (bytes). 10 datasets per page by default, at most 1,000.
- Rows carry a README excerpt, task categories, declared licenses, row-count bucket, `main_branch_bytes`, modalities, formats, languages, gating, downloads, and likes

---

### `hfhub_search_spaces` <sub>tool</sub>

- `query` matches words in repository IDs. Filters: `author`, `sdk` (`gradio`, `docker`, `static`, `streamlit`), `uses_model`, `uses_dataset`, and up to 10 `tags` (`mcp-server` finds Spaces that expose an MCP server). The Hub cannot filter Spaces by license.
- `sort`: `likes` (default), `trending`, `created`, or `modified`. 25 Spaces per page by default, at most 1,000.
- Rows carry title, short description, SDK, `runtime_stage`, declared license, linked models and datasets, and likes

---

### `hfhub_get_repo` <sub>tool</sub>

- Takes `repo_type` (`model`, `dataset`, `space`) and `repo_id`. An old or re-cased ID resolves to the current one, reported beside `requested_id`.
- Every type returns declared license, head `commit` of the main branch, likes, papers, and tags; models and datasets add gating and downloads. Models add parameter counts, base models, training datasets, and derived-model counts; datasets add row-count bucket and formats; Spaces add SDK version, entry file, hardware, running state, and app URL.
- Models also list `inference_providers`, the hosted APIs the Hub names for them, and `newer_version` when the author names a successor. No listed provider says nothing about running the model yourself.
- `security_scan: true` adds the files that the Hub's malware and pickle scanners flagged. An empty list does not mean the repository has no pickle files.
- `evaluation_results: true` adds a model's benchmark scores, or a benchmark dataset's leaderboard (`leaderboard_task` picks the task). 25 by default, with `evaluation_limit` for more. Anyone can submit a score by pull request, so read its notes and source.

---

### `hfhub_read_card` <sub>tool</sub>

- A README of up to 24,000 bytes comes back whole. A longer one comes back as an outline; call again with up to 100 numbers in `sections`. Section 0 is the metadata block. Each section has its `offset`, so `hfhub_read_file` can read a very large one in parts.
- `revision` defaults to `main`. Pass the returned `commit` as `revision` so section numbers keep their meaning.
- Works on gated repositories. A repository with no README returns `card_found: false`.

---

### `hfhub_read_file` <sub>tool</sub>

- Takes `path`, `revision` (default `main`), `offset`, and `max_chars` (default 24,000, no upper limit). A longer file returns `next_offset`.
- Text only: binary files and files stored in LFS, such as most weights, are refused as `not_text`. A file over 16 MiB is not read.
- In a gated repository only `README.md` can be read (`repo_gated` otherwise)

---

### `hfhub_list_files` <sub>tool</sub>

- Lists one folder (`path`, root when omitted) at `revision` (default `main`), or the whole tree with `recursive: true`. 25 entries per page by default, at most 1,000.
- Entries carry path, type, size, `git_oid` (present in gated repositories too; compare it between two revisions to see what changed), and the SHA-256 of files stored in LFS (absent in gated repositories). The result adds `download_base_url`, and the first page adds `folder_bytes`.
- `include_last_commit: true` adds the commit that last changed each entry and lowers the page maximum to 100

---

### `hfhub_list_refs` <sub>tool</sub>

- Returns `branch`, `tag`, and `convert` refs (copies the Hub converted, such as a dataset's Parquet version), each with its commit and the `revision` to pass to other tools. Pull request refs are left out.
- `name_contains` filters by words in the name. 25 refs per page by default, with no maximum; `totalCount` gives the exact number.
- Not available for gated repositories (`repo_gated`)

---

### `hfhub_lookup_vocabulary` <sub>tool</sub>

- `repo_type` is `model` or `dataset`, and `kind` is `task`, `library`, `license`, `language`, or `other`. Datasets also have `subtask`, `modality`, `format`, and `size_category`.
- Entries carry `value`, `label`, and `tag`, and `filter_input` names the search input that takes the value. `name_contains` matches all three; 25 entries per page by default, with no maximum.
- Lists are kept for 24 hours; if a refresh fails, the old copy is returned with a notice

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Hugging Face-specific:

- `repo_id` accepts `namespace/name` or a huggingface.co address
- Task, library, language, license, modality, and format filters ignore case, spaces, hyphens, and underscores in listed values, and a language can be given by English name (`Japanese` for `ja`). A value missing from the Hub's list is still sent.
- Pasted typographic dashes and quotes are read as plain ones, and a language name can be typed without its accents
- A search that matches nothing says when the Hub spells an account, model, or dataset name differently, or has no public record of it
- Request pacing under the Hub's quotas, one retry for transient failures, and an in-process cache: searches and file listings for 60 s, records and file contents for 5 min

Agent-friendly output:

- Licenses, tags, and cards are what each author declared, and can be missing or wrong; benchmark scores are claims that anyone can submit. Record, card, and file reads return a commit hash, so an answer can name the version it came from.
- Searches report no total, because the Hub gives none; `next_cursor` is present while more rows remain, and `appliedFilters` shows each filter as it was sent
- Failures carry a typed `reason` (such as `repo_not_found`, `repo_gated`, `revision_not_found`, `rate_limited` with `retryAfter`) and a recovery hint
- Card and file text is shown in code fences and labeled as written by the repository's authors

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

An optional [`HF_TOKEN`](#hf_token) raises the request quota for searches and record reads (`-e HF_TOKEN=your-token`, or an `env` entry). For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `HF_TOKEN` | Hugging Face token that raises the request quota for searches and record reads. Must be fine-grained with no permissions; any other is ignored. See [HF_TOKEN](#hf_token). | none |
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

Every tool works without a token. `HF_TOKEN` only raises the request quota; it is never used to reach private or gated content.

To use it, [create a token](https://huggingface.co/settings/tokens) of the **fine-grained** type and grant it **no permissions**. The server first asks the Hub what the token can do, and sends it on search and repository-record requests only when the Hub confirms it has no permissions of its own. File, card, file-list, ref, scan, score, and vocabulary requests never carry it.

Any other token, such as a read or write token or a fine-grained one with a permission, goes only to that check. The server then logs one warning and makes its requests without it. The check repeats every 10 minutes, so a permission added to a token later can go unnoticed for that long. Create a separate token for this server and leave it unchanged.

### Rate limits

The Hub counts requests in 5-minute windows, per IP address or, when a request carries a token, per account. The server paces itself below those quotas, and every caller of one process shares its limits:

| Requests | Per 30 seconds | Per 5 minutes |
|:---|:---|:---|
| API, sent without a token | 60 | 480 |
| API, with an accepted token (searches and records) | 120 | 960 |
| Cards and files | 300 | 2,900 |

A call that would wait more than 10 seconds for a slot fails with `rate_limited` and a `retryAfter` in seconds.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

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

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
