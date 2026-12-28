# Jama Connect and the shared MCP adapter

**Status.** Knowledge searches approved Jama projects and follows upstream and downstream relationships. Reviewed extractions can create Jama items at configured destinations. Live tenant verification and the broader agent tools remain.

## ISE implementation

The Python `McpClient` reads a `mcp_servers` deployment registry via `MCP_SERVERS`. Entries specify a secret and server/transport configuration. The Jama secret contains `client_id`, `client_secret` and `base_url`. The client obtains an OAuth client-credentials token through `/rest/oauth/token`. It uses JSON-RPC at `/mcp/mcp-core`, handling initialization, tool discovery, calls and response framing. `JamaAdapter` handles Jama-specific tool names and result parsing. `JamaClient` uses `/rest/v1` for operations such as comments, bulk reads, resolving references and relationship traversal with `suspect` flags. Agent tools include `jama_search`, `jama_get_item`, `jama_trace_downstream`, `jama_open_comments` and constrained discovery/call tools. Legere exposes Jama as a selectable source.

Write transport is gated by `JAMA_WRITES_ENABLED` and `JAMA_WRITABLE_PROJECTS`, with the privileged context passed by approved-proposal executors. `jama_change_executor.py` implements field updates, comments, relationships and creation. It verifies live project/parent data at execution time.

## Build in agrippa-web

1. Configure the target tenant, read credentials and project scope. Run the ISE Python adapter as a service or add a server-side MCP client that handles initialize, list/call, JSON and SSE envelopes, token expiry and bounded results. Fail closed on unknown tools. Export an explicit read allowlist, even when the vendor advertises additional operations.
2. Add typed adapters `searchRequirements`, `getItem`, `traceDownstream` and `getOpenComments`. Normalize Jama document keys versus numeric IDs, carry project and relationship direction, detect repeated nodes and cap traversal. Include `{id,key,title,project,status,text,url,suspect}` where applicable. Use the ISE adapters' REST path for features that need REST data.
3. Register an opt-in Jama source and the read-only agent tools. Where a service credential can see multiple Jama projects, apply Agrippa's allowed-project policy to results and exact item reads. Add [external approval](../change-approval/README.md) and separate write credentials for any write operation. Let the agent create proposals only.
4. For [requirements extraction](../requirements/README.md), expose writable projects, allowed item types and eligible parents through a target picker. Re-resolve parent/project at execution even when the selected option came from the picker.

## Acceptance

Test a tenant fixture for key and numeric lookup, a trace with a suspect edge, comment retrieval, token expiry and an unexpected tool from discovery. Verify a disallowed project is hidden, a proposed write makes no Jama call and an approved write to a test project enforces the configured type and parent.

ISE references: `docs/JAMA_INTEGRATION.md`, `docs/MCP_HARNESS.md`, `applications/shared/mcp_client.py`, `applications/shared/jama_client.py`, `applications/shared/jama_change_executor.py`, `applications/ai_agent/tools/jama.py`.
