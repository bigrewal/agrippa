# Agent personas, multi-repository analysis and Aider

**Gap.** agrippa-web has Ask and Code threads with built-in Codex operations, user interactions and patch review. ISE-agrippa also has task-specific personas, index-backed analysis across repositories and an alternate coding runtime. Port the task contracts and specialized tools first. The choice of runtime is independent of the other integrations.

## ISE implementation

`ai_agent/main.py` builds a run from ticket, mode, repo references and model settings. Personas declare capabilities and tool exclusions. `tools/base.py` defines tool registration, input schemas and structured results. `core/react_loop_v2.py` runs the model/tool loop with progress and completion handling. SCOPE can search indexed code and docs and can request an approved read-only clone when exact branch context is needed. EXPLORE adds interactive read tools. IMPLEMENT changes files and performs test/review steps. CODER uses `core/coder_loop.py` and `core/coder_engine.py` to drive Aider. GREENFIELD targets a newly created repo. Requirements and enrichment personas define structured outputs for their workflows. Specialized tools trace symbols, dependencies, application flow and AWS resource consumers using code and infrastructure inputs.

## Build in agrippa-web

1. Keep `server/codex.mjs` as the execution adapter. Add mode configuration declaring allowed dynamic tools, workspace kind, runtime limits and expected output. Register only allowed tools on the thread and enforce the same allowlist at gateway dispatch. For read-only modes provision snapshot tools and read-only connector permissions.
2. Add multi-repo context to the [run model](../ticket-workflow/README.md). Resolve each authorized `{repo,branch,commit}` before reading. Use [code index](../code-index/README.md) search for symbols and discovery. Provide bounded, explicit clone/file-read operations for exact branch files. Tag every result with repo and revision so cross-repo conclusions are traceable.
3. Implement specialized analysis tools as small composable read adapters. Index symbol definitions and import references. Build application flow and AWS resource consumer lookups from code and IaC evidence. Return paths and citation locators so findings can be checked. Return a validated scoping result or patch/test artifact before marking automation complete.
4. If Aider parity is required, add it behind the coding runtime interface as an isolated worker. Pass approved workspace, model config, selected files and a structured brief. Convert Aider output to the existing progress events and collect its patch and test outcomes. The ISE Aider cache builder uses code-upload events to precompute tree-sitter cache artifacts. Cache reuse can follow the runtime integration once content/revision keys are defined.

## Acceptance

Verify the same run mode cannot claim extra tools via a request body, and a read-only run cannot mutate a repository. Scope a fixture across two repositories and confirm both revisions appear in the result. Compare Codex and Aider workers on the same small coding fixture if both are enabled, including cancellation and patch review.

ISE references: `applications/ai_agent/main.py`, `applications/ai_agent/tools/base.py`, `applications/ai_agent/core/react_loop_v2.py`, `applications/ai_agent/core/coder_loop.py`, `applications/ai_agent/core/coder_engine.py`, `applications/ai_agent/tools/cross_repo.py`, `applications/aider_cache_builder`.
