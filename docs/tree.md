# huggingface-hub-mcp-server - Directory Structure

Generated on: 2027-01-02 07:39:33

```text
huggingface-hub-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── huggingface-hub-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── get-repo.tool.ts
│   │       │   ├── list-files.tool.ts
│   │       │   ├── list-refs.tool.ts
│   │       │   ├── lookup-vocabulary.tool.ts
│   │       │   ├── read-card.tool.ts
│   │       │   ├── read-file.tool.ts
│   │       │   ├── read-rows.tool.ts
│   │       │   ├── search-datasets.tool.ts
│   │       │   ├── search-models.tool.ts
│   │       │   └── search-spaces.tool.ts
│   │       ├── count-limit.ts
│   │       ├── cursor.ts
│   │       ├── dataset-structure.ts
│   │       ├── evaluation.ts
│   │       ├── long-lists.ts
│   │       ├── name-checks.ts
│   │       ├── notices.ts
│   │       ├── optional-read.ts
│   │       ├── render.ts
│   │       ├── schema-helpers.ts
│   │       └── space-hardware.ts
│   ├── services/
│   │   └── huggingface-hub/
│   │       ├── cache.ts
│   │       ├── card.ts
│   │       ├── dataset-viewer.ts
│   │       ├── evaluation.ts
│   │       ├── feature-type.ts
│   │       ├── http-failures.ts
│   │       ├── http.ts
│   │       ├── hub-service.ts
│   │       ├── hub-token.ts
│   │       ├── identifiers.ts
│   │       ├── normalize.ts
│   │       ├── plain-text.ts
│   │       ├── schemas.ts
│   │       ├── space-hardware.ts
│   │       ├── text-file.ts
│   │       ├── types.ts
│   │       └── vocabulary.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   └── huggingface-hub/
│   │       ├── card-long.md
│   │       ├── card-short.md
│   │       ├── dataset-viewer.json
│   │       ├── errors.json
│   │       ├── evaluation-model.json
│   │       ├── example-calls.ts
│   │       ├── leaderboard.json
│   │       ├── read-card.ts
│   │       ├── record-dataset-no-card.json
│   │       ├── record-dataset.json
│   │       ├── record-model-gguf.json
│   │       ├── record-model-license-other.json
│   │       ├── record-model.json
│   │       ├── record-space.json
│   │       ├── refs.json
│   │       ├── scan-flagged.json
│   │       ├── search-datasets.json
│   │       ├── search-models.json
│   │       ├── search-spaces.json
│   │       ├── space-hardware.json
│   │       ├── success-headers.json
│   │       ├── tree-gated.json
│   │       ├── tree-last-commits.json
│   │       ├── tree-recursive.json
│   │       ├── tree.json
│   │       ├── vocabulary-datasets.json
│   │       └── vocabulary-models.json
│   ├── fuzz/
│   │   └── tools.fuzz.test.ts
│   ├── helpers/
│   │   ├── evaluation-content.ts
│   │   ├── hub-fetch.ts
│   │   ├── record-extras.ts
│   │   ├── stand-in-hub.ts
│   │   └── tool-harness.ts
│   ├── integration/
│   │   └── server-contract.int.test.ts
│   ├── services/
│   │   └── huggingface-hub/
│   │       ├── cache.test.ts
│   │       ├── card.test.ts
│   │       ├── evaluation.test.ts
│   │       ├── feature-type.test.ts
│   │       ├── http.test.ts
│   │       ├── hub-service.test.ts
│   │       ├── hub-token.test.ts
│   │       ├── identifiers.test.ts
│   │       ├── normalize.test.ts
│   │       ├── plain-text.test.ts
│   │       ├── schemas.test.ts
│   │       ├── text-file.test.ts
│   │       └── vocabulary.test.ts
│   ├── smoke/
│   │   └── definitions.smoke.test.ts
│   └── tools/
│       ├── count-limit.test.ts
│       ├── cursor.test.ts
│       ├── dataset-structure.test.ts
│       ├── evaluation.test.ts
│       ├── get-repo.tool.test.ts
│       ├── list-files.tool.test.ts
│       ├── list-refs.tool.test.ts
│       ├── lookup-vocabulary.tool.test.ts
│       ├── name-checks.test.ts
│       ├── notices.test.ts
│       ├── optional-read.test.ts
│       ├── read-card.tool.test.ts
│       ├── read-file.tool.test.ts
│       ├── read-rows.tool.test.ts
│       ├── render.test.ts
│       ├── schema-helpers.test.ts
│       ├── search-datasets.tool.test.ts
│       ├── search-models.tool.test.ts
│       ├── search-spaces.tool.test.ts
│       └── space-hardware.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
