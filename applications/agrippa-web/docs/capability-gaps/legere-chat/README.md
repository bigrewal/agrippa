# Legere multi-source chat and Dig Deeper

The main Agrippa chat can search Jira, Confluence, and uploaded documents, cite the evidence, and continue into implementation in the same Codex thread. Codex chooses when to look up Jira or Confluence based on the request and checks access through the caller’s connected account. Use the composer’s `+` menu or type `@` to explicitly attach sources, including uploaded documents. The Knowledge page manages uploads and Atlassian sign-in.

## ISE implementation

`applications/shared/source_selection.py` treats `docs`, `code`, `confluence`, `jira` and `jama` as an atomic set. CodeSense belongs to the code path alongside the code index. The engine classifies and decomposes broad queries, routes them, searches the enabled sources, builds bounded context and streams a Bedrock response with citations. It applies private-document visibility during retrieval and uses user OAuth for Jira and Confluence. The UI fetches `/legere/config` and talks to a separate chat Function URL. The ISE handler produces SSE framing but the checked-in Function URL uses buffered invocation, so the browser can receive the events together. Sessions support pinning and deletion. Dig Deeper launches an ECS Explore task via `POST /legere/explore`, polls `GET /legere/explore/{session_id}/{message_id}?since_version=N` and handles human answers via `POST .../respond`.

## Remaining work

1. Add [Jama](../jama/README.md) and evaluate when to surface the [code index](../code-index/README.md) as a selectable source alongside native Codex checkout tools and [CodeSense](../codesense/README.md).
2. Extend text citations to support figures from eligible [uploaded documents](../document-ingest/README.md).
3. Offer Dig Deeper as a longer-running read-only turn in the same conversation. Reuse progress, interaction, reconnect, and cancellation handling. Keep the same source permissions as a regular turn.

## Acceptance

From `applications/agrippa-web`, run `AGRIPPA_CODEX_BIN=/path/to/codex node server/test/hosted.mjs --knowledge-chat` with the local worker image available. The fixture verifies citation links and document sections, user-scoped sources, a partial source failure, editing a cited turn, and a patch from the same Codex thread. AWS deployment verification is separate.

ISE references: `applications/shared/source_selection.py`, `applications/shared/chat_engine.py`, `applications/legere_chat/lambda_function.py`, `applications/legere_chat/explore_api.py`, `applications/shared/explore_launcher.py`, `applications/ui/src/data/LegereAPI.js`.
