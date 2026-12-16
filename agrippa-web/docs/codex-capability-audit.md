# Codex harness capability audit

This records what Agrippa's local gateway exercises through the configured Codex app-server. The protocol definitions in a checkout may differ from the binary configured by `AGRIPPA_CODEX_BIN`; feature availability must be verified against that binary and each model provider.

| Capability | Gateway support and verification |
| --- | --- |
| Threads and turns | Starts and resumes threads, preserves model settings and transcripts, streams agent messages and reasoning, and supports editing the last eligible message. The real app-server smoke test covers recovery and thread forks. |
| Stop | Sends `turn/interrupt`, requests cleanup of background terminals, and waits for the terminal list to empty. A live xAI test checks that a delayed shell write never occurs and that a follow-up succeeds. Startup is cancellable. If cleanup cannot be confirmed, the run reports failure instead of claiming a clean stop. |
| Steering | Sends `turn/steer` with the expected turn ID and a client message ID. The gateway persists accepted guidance once, including when completion races its acknowledgement. A real xAI test covers steering and follow-up. |
| Coding | New chats use a per-chat clone. Codex can execute commands, inspect files and modify the clone. The gateway streams command output and file changes, and the UI can review or apply a patch. A live xAI test covers edits, commands, resume and apply. Local Code runs have full host access. |
| Web search | Live web search is enabled. The fork's direct-provider documentation identifies support for xAI and Anthropic; actual availability also depends on the model and provider. Search activity is exposed when the app-server emits it. |
| Local image viewing | `view_image` is enabled in coding sessions and image-view activity is rendered. Chat image attachments are sent as native Codex image inputs and retained in the local transcript. Protocol tests cover attachment input, validation, persistence and editing. Live xAI tests passed with a clear two-colour fixture; an earlier simple-image response was incorrect, so model vision quality still varies. |
| MCP | An optional `AGRIPPA_MCP_CONFIG` TOML file configures native MCP servers. `GET /api/agent/sessions/{id}/capabilities` queries `mcpServerStatus/list` for a running or recently used Codex session. A fixture verifies a real MCP call and its activity. Connection management, OAuth and MCP elicitation UI remain to be built. |
| Skills | Codex can discover repository skills in the session workspace. The capabilities endpoint uses `skills/list`; a fixture verifies discovery. Agrippa has no explicit skills picker yet. |
| Multi-agent | Enabled by default in coding sessions. Live xAI and Anthropic tests with the updated Codex fork spawned a subagent and received its answer; a live stop test verified a child command did not continue. Set `AGRIPPA_ENABLE_MULTI_AGENT=0` to disable it. Child agents do not inherit Agrippa dynamic tools. |
| Interactive requests | User questions and the supported command/file approval requests are displayed and persisted. MCP elicitation and additional-permissions requests are not supported yet. |
| Apps and plugins | Disabled in the generated Codex configuration. The direct-provider adapters do not establish support for the desktop app's private connectors. App/plugin discovery, authentication and UI remain unimplemented. |
| Other native events | Command, file, dynamic-tool, MCP, subagent, search, image-view, live plan updates, reasoning and agent-message events are mapped. The gateway does not yet render every protocol item or expose token usage. |
| Provider compatibility | Bedrock, xAI and Anthropic can be configured; switching within an existing thread follows the fork's supported routing. Live xAI and Anthropic tests cover images, search and subagent delegation. The configured Codex fork includes fixes for provider-specific subagent issues. Bedrock is tested against a simulated endpoint, not a live AWS account. |

Agrippa creates a separate Codex home for each session and generates its configuration. It does not automatically inherit the desktop app's plugins or MCP configuration. Existing Ask chats retain their read-only snapshot; new chats use the coding workspace. The local gateway is not a multi-user AWS security boundary.

The composer offers `@Jira` for the existing draft tool. It inserts prompt text and does not connect an account or force a tool call. Jira Cloud creation requires gateway configuration and review.
