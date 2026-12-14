# Legere multi-source chat and Dig Deeper

**Gap.** agrippa-web already persists chats, shows streamed Codex activity and lets users steer or stop a turn. ISE-agrippa adds retrieval across selected knowledge sources, citations, document figures, and an async Explore route for deeper questions.

## ISE implementation

`applications/shared/source_selection.py` treats `docs`, `code`, `confluence`, `jira` and `jama` as an atomic set. CodeSense belongs to the code path alongside the code index. The engine classifies and decomposes broad queries, routes them, searches the enabled sources, builds bounded context and streams a Bedrock response with citations. It applies private-document visibility during retrieval and uses user OAuth for Jira and Confluence. The UI fetches `/legere/config` and talks to a separate chat Function URL. The ISE handler produces SSE framing but the checked-in Function URL uses buffered invocation, so the browser can receive the events together. Sessions support pinning and deletion. Dig Deeper launches an ECS Explore task via `POST /legere/explore`, polls `GET /legere/explore/{session_id}/{message_id}?since_version=N` and handles human answers via `POST .../respond`.

## Build in agrippa-web

1. Add a source set to `src/features/agents/Composer.tsx` and the request DTO in `src/api/agent.ts`. Pass only allowed and configured sources to the gateway. Persist selection alongside turn inputs. Existing local Ask runs keep their current behavior when invoked through the existing request shape.
2. Define a common source adapter `search({query,identity,filters,deadline})` returning citations of the form `{id,source,title,url,excerpt,locator}` with an independent result status. Implement or reuse [documents](../document-ingest/README.md), [code index](../code-index/README.md), [CodeSense](../codesense/README.md), [Jira](../jira/README.md), [Confluence](../confluence/README.md) and [Jama](../jama/README.md) adapters.
3. Fan out independent reads in parallel with per-source timeouts, caller ACLs, deduplication, result caps and a total model context limit. Pass formatted context and citation IDs into the existing Codex turn or an isolated model gateway. Keep source content out of tool instructions. Emit typed source/citation events alongside token and status events. Use `timeline.ts` and the existing session store to make citations reloadable. Render citations and resolve document figure links through an authenticated route.
4. For Dig Deeper, add a read-only long-running worker and record a run ID with source set, caller, state and monotonic event version. Return the ID immediately. Adapt existing progress and interaction components to polling or the existing streaming gateway. Map questions by run and request ID and allow cancel. Keep read permissions and document visibility identical to a normal turn. For model-initiated proposals use [external change approval](../change-approval/README.md).

## Acceptance

Ask a fixture question combining Jira, Confluence and code. Verify citations point to the right artifact and source toggles exclude disabled sources from both lookup and prompt. Simulate one failed source and an inaccessible document. Reload an active Explore run, answer an outstanding question once and verify completion or cancellation is persisted.

ISE references: `applications/shared/source_selection.py`, `applications/shared/chat_engine.py`, `applications/legere_chat/lambda_function.py`, `applications/legere_chat/explore_api.py`, `applications/shared/explore_launcher.py`, `applications/ui/src/data/LegereAPI.js`.
