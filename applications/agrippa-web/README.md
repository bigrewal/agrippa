# Agrippa web workspace

The frontend uses React, TypeScript, Vite and React Router. Run `npm ci` to install dependencies. `npm run build` checks types and writes static assets to `dist/`.

Codex automatically chooses relevant tools from the chat’s configured connections. The workspace’s [hosted tool setup](../../infrastructure/README.md#automatic-chat-tools) covers documents, Atlassian, CodeSense, Jama, GitHub, and hosted MCP.

See the [ISE-agrippa capability comparison and implementation guides](docs/capability-gaps/README.md) for features to port to this workspace.

## Local repository questions

Build the Agrippa-compatible Codex fork with `cargo build --locked --release --bin codex` from its `codex-rs` directory. Set `AGRIPPA_MODEL_PROVIDER` for the default provider and `AGRIPPA_MODEL` to override its default model. To make several providers available in the picker, list them in `AGRIPPA_MODEL_PROVIDERS`, including the default provider.

| Provider setting | Default model | Credentials |
| --- | --- | --- |
| `bedrock` (default) | `global.xai.grok-4.7` | AWS credential chain and an AWS region |
| `anthropic` | `claude-sonnet-5.5` | `ANTHROPIC_API_KEY` |
| `xai` | `grok-4.7` | `XAI_API_KEY` |

Start the gateway from this project. For example, use the existing ignored provider environment file in the Codex fork:

```sh
AGRIPPA_CODEX_BIN=/absolute/path/to/codex-rs/target/release/codex \
AGRIPPA_REPO_DIR=/absolute/path/to/repository \
AGRIPPA_MODEL_PROVIDER=xai \
AGRIPPA_MODEL_PROVIDERS=xai,anthropic \
AGRIPPA_PROVIDER_ENV_FILE=/absolute/path/to/codex-rs/model-provider/.local.env \
npm run agent
```

For direct providers, the gateway uses the exported key if present, otherwise it reads the selected key from `AGRIPPA_PROVIDER_ENV_FILE` without executing the file. For Bedrock, use `AGRIPPA_MODEL_PROVIDER=bedrock` and set `AWS_REGION` for the selected model. Existing `AGRIPPA_BEDROCK_MODEL` settings still work for Bedrock.

Set `AGRIPPA_CODEX_WORKER_IMAGE=agrippa-codex-worker:local` on the gateway to run new coding chats and ticket implementations in a per-session Docker container. Follow the [worker image setup](../../infrastructure/README.md#interactive-codex-worker). In Recent, the blue dot marks a running chat. You can open it, reload the page, or send guidance from the composer while the agent works.

## CodeSense repository questions

CodeSense is an optional tool for new Codex chats in the gateway's configured repository. Ask an architecture or code-flow question, or select **@CodeSense** in the composer. Codex can verify indexed findings against the checkout and can continue with local code if the index is unavailable. Existing chats retain the tools registered when they were created.

For hosted coding chats, use the [AWS repository grant and CodeSense setup](../../infrastructure/README.md#codesense). Codex can call the tool automatically.

Set the following on the gateway before starting it.

| Setting | Value |
| --- | --- |
| `CODESENSE_ENABLED` | `true` |
| `CODESENSE_API_URL` | HTTPS service base URL, including the stage prefix if it has one |
| `CODESENSE_REGION` | CodeSense API and Lambda region, default `eu-west-2` |
| `CODESENSE_REPO_NAME` | Exact name in the CodeSense catalog, default the basename of `AGRIPPA_REPO_DIR` |
| `CODESENSE_SECRET_NAME` | Secrets Manager secret containing a JSON `api_key` |
| `CODESENSE_SECRET_REGION` | Secret region, default `AWS_REGION`, `AWS_DEFAULT_REGION`, or `us-east-1` |
| `CODESENSE_LAMBDA_NAME` | Optional function name or ARN for direct query invocation |
| `CODESENSE_API_KEY` | Optional gateway environment override for the usage-plan key |

The gateway uses the standard AWS SDK credential chain. The application role needs access to the [CodeSense service routes and key](../../infrastructure/README.md#codesense). Direct Grok or Anthropic can run locally alongside this integration. CodeSense service authentication is independent of the chat model provider. [AWS SDK credential chain](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html)

## Atlassian and Confluence

Register one Atlassian Cloud OAuth 2.0 app with `read:content-details:confluence`, `read:page:confluence` and `read:jira-work` scopes. Configure the gateway with `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` and `ATLASSIAN_CALLBACK_URL`. The local callback is `http://localhost:8765/api/agent/atlassian/callback` when you use that Agrippa URL. Register the exact callback URL with the provider and open Agrippa on the matching origin. [Atlassian OAuth app configuration](https://developer.atlassian.com/cloud/confluence/oauth-2-3lo-apps/)

In **Knowledge → Confluence**, connect Atlassian and choose one of the authorized sites. Start a new chat and ask a Confluence question or use **@Confluence**. Codex searches pages and reads the selected page with the caller's OAuth grant. Answers can cite direct links to the source. Jira drafts, imports, planning and analytics still use the separate local Jira account.

The local gateway keeps grants in memory. Reconnect after the grant expires or the gateway restarts. The browser's local session cookie scopes Atlassian-enabled chat history. Disconnect stops new reads. Previously saved answers remain in the browser owner's chat history. The local gateway trusts the OS account and should remain bound to loopback. A hosted deployment needs authenticated user identity and isolated workers before using real shared credentials or content.

Run the local permission fixture with `AGRIPPA_CODEX_BIN` pointing to the release binary.

```sh
node server/test/atlassian.mjs
```

## Documents and requirements

Open **Knowledge → Documents** to upload a PDF with selectable text, Word (.docx), PowerPoint (.pptx), Markdown, or UTF-8 text file. The local gateway accepts files up to 10 MB. It stores the extracted source sections, scoped to the current browser. Each upload is a separate source, so an older review keeps the evidence it originally cited. Textless PDF pages and slides are counted in the document list.

Install the PDF and Office parser dependencies from this directory.

```sh
python3.12 -m venv ../document_processor/.venv
../document_processor/.venv/bin/python -m pip install -r ../document_processor/requirements.txt
```

The gateway uses that interpreter when present. Set `AGRIPPA_DOCUMENT_PYTHON` to use another Python installation with the same dependencies. Markdown and text are parsed directly by the gateway.

In **Knowledge → Requirements**, start an extraction from up to four uploaded documents with at most 120,000 extracted characters in total. Codex reads ordered batches using the gateway's configured model. The gateway verifies that each citation quotes a section from the submitted batch. Review candidates, open their source sections, edit the text, and save selections. Documents and saved reviews survive a gateway restart. Jama and Jira transfer are separate workflows.

Run the end-to-end fixture with `AGRIPPA_CODEX_BIN` set to the release binary.

```sh
node server/test/knowledge.mjs
```

## Jira Cloud drafts

Under **Tickets → Proposals**, create a proposal against the gateway's configured repository. **Run scoping** sends the work request to the default model and lets Codex inspect tracked text files at the recorded commit. Review the resulting scope, acceptance criteria and repository evidence, or submit a manual scope. The proposal and its review history are saved in the local gateway data directory. Closing the browser leaves scoping running. Restarting the gateway during a run leaves a retryable proposal.

After approval, **Implement with Codex** starts a linked coding session with the approved scope and acceptance criteria at that commit. Open the proposal from the chat header or reopen the coding session and its diff from the proposal. To apply a local patch, the original workspace must still be at the approved commit. GitHub publishing is offered when the configured repository's GitHub origin has a writable default branch or current branch at the approved commit. Draft PR creation uses the existing reviewed diff flow and records the PR link on the proposal.

In a **new chat**, ask Agrippa to draft a Jira ticket. Codex can inspect the repository and call Agrippa's `draft_jira_ticket` tool. The draft appears in the conversation and under **Tickets**, where it can be reviewed and edited. Saving a draft does not contact Jira. The user must select **Create in Jira** on the reviewed draft to submit it.

New chats can also search Jira by text or look up an issue key using `jira_search` and `jira_get_issue`. From **Tickets → Import from Jira**, preview an issue by key and create a linked proposal at the displayed commit. The import reads Jira and saves a proposal locally. Importing the same issue again opens its existing proposal, and **Run scoping** sends the reviewed issue text and optional context to Codex. These read paths use the configured gateway account and its permissions. Hosted per-user OAuth remains a separate integration. Existing chats keep their original tool list, so start a new chat to access newly registered tools. Jira search and import were verified with fixtures and await live Jira Cloud verification.

To connect to Jira Cloud, provide these environment variables to the local gateway before starting it:

```sh
export AGRIPPA_JIRA_BASE_URL='https://your-site.atlassian.net'
export AGRIPPA_JIRA_EMAIL='your-email@example.com'
export AGRIPPA_JIRA_API_TOKEN='your-jira-api-token'
export AGRIPPA_JIRA_PROJECT='PROJECT' # optional default
export AGRIPPA_JIRA_ISSUE_TYPE='Task'  # optional default
```

Use an Atlassian API token belonging to an account with access to the target project. Do not commit credentials. Jira configuration is read at gateway startup; restart it after changing these variables. Drafting works without Jira credentials. This preview supports the project, issue type, summary and description fields; Jira projects with other required fields can reject creation. If the gateway cannot determine whether Jira created a ticket, the draft is marked **Check Jira** and cannot be resubmitted automatically. After checking Jira, you can link the existing issue or explicitly allow a retry.

Under **Tickets → Analytics**, enter a project key and optionally select a sprint. The read-only gateway report loads up to 60 sprint issues, checks Jira worklog coverage and calculates effort variance and child-task compliance. Grouping and thresholds can be reapplied to the same 30-minute snapshot. **Explain with Codex** sends the summary and up to eight issue-key examples to the configured model. The gateway discovers the Jira Sprint and Team fields or accepts custom-field IDs via `AGRIPPA_JIRA_SPRINT_FIELD` and `AGRIPPA_JIRA_TEAM_FIELD`. **View example report** works without a Jira connection.

The Jira variables are removed from Codex's inherited environment, but coding mode has full host access and is not a security boundary. A production AWS deployment needs isolated workers, per-user authentication and a separate credential/write service to enforce approval. The Jira Cloud REST v3 API uses [Atlassian Document Format](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post) for descriptions.

Models and reasoning effort can change between turns. Codex's native xAI and Anthropic models can be selected in an existing chat when both providers are configured; switching to Bedrock requires starting the chat on Bedrock. The selected provider receives the conversation context and repository content the agent reads. This requires a Codex build with cross-provider routing support.

In a second terminal, run `npm run dev` and open the local URL Vite prints. The gateway listens on loopback and Vite proxies the browser requests. Agrippa snapshots the configured repository's current HEAD at gateway startup; each chat retains its original revision, and the agent can list and read regular text files from that commit.

Chats, streamed activity, and Codex thread data persist locally in a private per-repository directory under `~/.agrippa/web/`. Set `AGRIPPA_DATA_DIR` to choose a different location. These files contain conversation and repository-derived content; they are not encrypted by Agrippa. Reloading or restarting restores the chat and resumes its Codex thread. An interrupted run is marked as stopped; it is not automatically retried. Keep the saved Git revision and configured providers available to continue the chat. This local single-gateway file store is not an AWS deployment or multi-user storage.

Use the menu beside a recent chat to rename or permanently delete it. Deletion removes the chat's saved activity and its private Codex thread data; an active run must finish or be stopped first. While the agent is working, type a message and use Send guidance to steer the active turn, or use Stop to interrupt it. Guidance is saved only when Codex accepts it; if the run finishes first, the draft remains in the composer so it can be sent as a new message.

After a turn completes successfully, click the latest message to revise and resubmit it. Press Escape or click away to cancel. Agrippa forks the Codex conversation before that turn, retaining the earlier context. A turn containing mid-run guidance cannot currently be edited. Editing does not undo file changes, commands or other effects from the previous run, and the superseded transcript remains in the local chat data until the chat is deleted.

## Sprint planning

Install OR-Tools in the sibling worker directory using Python 3.12:

```sh
python3.12 -m venv ../plan_optimizer/.venv
../plan_optimizer/.venv/bin/python -m pip install -r ../plan_optimizer/requirements.txt
```

The gateway uses that virtual environment when present. Set `AGRIPPA_PLAN_PYTHON` to use a different Python interpreter with the worker dependencies installed.

Create a plan, choose Jira work with **Find with Codex** or add known keys, set team availability, and generate the schedule. OR-Tools places work on weekdays, uses the specified capacity and days off, respects skill requirements or an explicit assignee, and schedules prerequisites before their dependents. Effort uses a manual estimate first, then Jira's original estimate, then a one-day default. Assignments occupy whole workdays. **Explain with Codex** summarizes the saved solver output. Manual plans and scheduling work with Jira disconnected.

**Review Jira changes** lists the issues that will gain or lose the plan’s label. A retry checks the current labels and can reconcile a write with an uncertain response. The local gateway account supplies Jira access. Time estimates and other Jira fields stay unchanged. Plans and completed results survive gateway restarts. An interrupted job can be retried.

The end-to-end fixture uses the release Codex binary, a simulated Bedrock endpoint, fixture Jira responses, and the real Python solver:

```sh
AGRIPPA_CODEX_BIN=/absolute/path/to/codex-rs/target/release/codex node server/test/planning.mjs
```

## Coding workspaces

For a new chat, the configured repository is selected by default. To choose another local Git repository, open the repository control above the composer and enter its absolute path. The branch control offers **Working tree**, which copies tracked and non-ignored untracked changes into the private clone, or a local branch, which starts from that branch's committed state. Ignored files and submodules are not included; repositories with submodules are currently rejected. The original working tree is not edited by the agent. Coding chats retain their workspace across gateway restarts, and deleting one permanently removes that workspace.

Coding chats use full host access: commands run without a sandbox or approval prompts and can access the computer's files and network, including the original repository. The agent starts in a private clone, but that clone is not a security boundary. Existing Ask chats continue to use read-only repository tools. Start a new chat to use a coding workspace. This is a local development setup, not a multi-user AWS isolation boundary. Agent command output is limited to 64 KiB per command in the activity view. Coding turns time out after 15 minutes.

Codex can request your input or approval during a turn. Questions and approval requests appear above the composer; respond there to let the agent continue. Only the decisions offered by Codex are shown. A pending request remains available if you refresh the page while the local gateway stays running. Stopping the turn, restarting the gateway, or a request resolving on its own makes it unavailable. Question answers marked secret are masked in Agrippa's interaction history; the answer is still sent to Codex and the model, which can include it in its own output.

Choose **Review changes** to inspect changed files and their diffs, including while the agent is working. Once the turn finishes, **Apply changes** checks that the reviewed diff is still current and applies it to the original repository. For a branch-based chat, the original repository must still be checked out on the selected branch at the selected commit. Conflicting changes are rejected; review the repository before trying again. Applying updates the review baseline, so subsequent agent changes can be reviewed separately. **Download patch** also saves a Git patch for manual use.

### GitHub personal access token

For GitHub repository and branch selection, configure the gateway with `AGRIPPA_GITHUB_ENV_FILE=/absolute/path/to/.local.env`, containing `GITHUB_PAT=...`, or use `AGRIPPA_GITHUB_TOKEN_FILE` for a file containing only the token, or `AGRIPPA_GITHUB_TOKEN` as an environment variable. Restart the gateway after changing it. Keep the file private and out of Git. The token needs repository metadata and contents read access; creating a draft PR also requires contents and pull request write permissions. The picker shows repositories accessible to that token, including accessible organization repositories.

In a new chat, select a GitHub repository and branch. Agrippa creates a local checkout at the selected commit. After reviewing the diff, **Create draft PR** checks that the diff and base are still current, writes the approved patch to a new `codex/agrippa-*` branch and opens a draft pull request. If the result is uncertain, retry with the original title and description; Agrippa checks the same branch and PR before trying again. Prepared repository checkouts persist in the local Agrippa data directory. The gateway does not pass GitHub credentials in the Codex environment or persist them in the checkout's Git configuration, but full-access local agents can access host files: this is not an isolation boundary or a multi-user credential service.

For a local smoke test of the real app-server protocol with a simulated Bedrock endpoint, run `AGRIPPA_CODEX_BIN=/absolute/path/to/codex node server/test/smoke.mjs`. It uses a synthetic repository and requires no AWS credentials.

## Local Codex MCP configuration

To make native MCP tools available in local sessions, set `AGRIPPA_MCP_CONFIG` to a TOML file containing only Codex `mcp_servers` entries. The gateway reads it at startup and supplies it to each session's Codex home. For example:

```toml
[mcp_servers.example]
command = "/absolute/path/to/server"
args = ["--stdio"]
```

Configured servers execute with the local gateway's permissions. Restart the gateway after editing the file. You can also add a remote MCP server under **+ → MCP**; Agrippa stores the URL in its private local data directory. Sign in, reconnect or remove a server from the connection menu, even before starting a chat. Connections and local OAuth credentials are shared across chats in this workspace. Removing a connection deletes its local OAuth credential; it does not revoke access at the provider. Servers from `AGRIPPA_MCP_CONFIG` are disabled locally rather than removed from the external file, and can be restored in the menu. Connection changes apply to existing chats on their next turn. Agrippa waits for active runs to finish before adding or removing servers.

Type `@` in the composer to find Jira and connected MCP servers. Use the arrow keys and Enter or click a result. A mention inserts the server name into the prompt to guide the agent; it does not itself invoke a tool.

The Add MCP server form accepts an optional registered OAuth client ID, client secret, scopes and local callback URL for servers that do not support dynamic registration. For GitHub OAuth apps, register the callback `http://127.0.0.1/callback` with GitHub and enter the same URL in the form. Codex may use a server-specific callback path when an OAuth provider does not support issuer identification. Edit a managed server to change these settings; saving disconnects it and requires sign-in again. Client secrets are saved in the local workspace's private connection configuration (mode 0600) and are not returned in the connection list; they are also included in the private Codex configuration for the hub and chat workers. Removing a managed server removes its locally stored client secret and OAuth token. Externally supplied `AGRIPPA_MCP_CONFIG` files are not modified on removal. The user must manage any provider-side grant or external configuration separately.

This requires the Agrippa-compatible Codex fork with `AGRIPPA_MCP_OAUTH_HOME` support. OAuth credentials are stored in a private workspace directory using Codex's file store; credentials from older per-chat homes are not migrated and may need sign-in again. Local full-access agents can access host files, so this is not a security boundary or an AWS multi-user credential service. MCP form and URL requests appear in chat. Some complex forms use a JSON entry fallback; device verification and arbitrary schema extensions are not supported yet.

Native multi-agent tools are enabled by default in coding sessions with a compatible Codex build. Set `AGRIPPA_ENABLE_MULTI_AGENT=0` to disable them. Spawned agents can use Agrippa's dynamic drafting tools while the parent run is active.

Type `/` in the composer to select an available skill. Select **+ → Goal** before sending an objective to let Codex continue working across turns. Stop pauses the goal, and the goal controls can resume or clear it. After an interrupted gateway, Agrippa pauses the goal before resuming the chat.

## Image messages

Use **+ → Attach images** or paste an image into the composer. Agrippa accepts up to four PNG, JPEG, WebP or GIF images, each up to 2 MB. Images are sent to the selected model provider and retained in the local chat transcript. Editing a message preserves its images. Image understanding depends on the selected model.
