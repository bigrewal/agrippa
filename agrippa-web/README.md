# Agrippa web workspace

The frontend uses React, TypeScript, Vite and React Router. Run `npm ci` to install dependencies. `npm run build` checks types and writes static assets to `dist/`.

## Local repository questions

Build the Agrippa-compatible Codex fork with `cargo build --locked --bin codex` from its `codex-rs` directory. Set `AGRIPPA_MODEL_PROVIDER` for the default provider and `AGRIPPA_MODEL` to override its default model. To make several providers available in the picker, list them in `AGRIPPA_MODEL_PROVIDERS`, including the default provider.

| Provider setting | Default model | Credentials |
| --- | --- | --- |
| `bedrock` (default) | `global.xai.grok-4.7` | AWS credential chain and an AWS region |
| `anthropic` | `claude-sonnet-5.5` | `ANTHROPIC_API_KEY` |
| `xai` | `grok-4.7` | `XAI_API_KEY` |

Start the gateway from this project. For example, use the existing ignored provider environment file in the Codex fork:

```sh
AGRIPPA_CODEX_BIN=/absolute/path/to/codex-rs/target/debug/codex \
AGRIPPA_REPO_DIR=/absolute/path/to/repository \
AGRIPPA_MODEL_PROVIDER=xai \
AGRIPPA_MODEL_PROVIDERS=xai,anthropic \
AGRIPPA_PROVIDER_ENV_FILE=/absolute/path/to/codex-rs/model-provider/.local.env \
npm run agent
```

For direct providers, the gateway uses the exported key if present, otherwise it reads the selected key from `AGRIPPA_PROVIDER_ENV_FILE` without executing the file. For Bedrock, use `AGRIPPA_MODEL_PROVIDER=bedrock` and set `AWS_REGION` for the selected model. Existing `AGRIPPA_BEDROCK_MODEL` settings still work for Bedrock.

Models and reasoning effort can change between turns. Codex's native xAI and Anthropic models can be selected in an existing chat when both providers are configured; switching to Bedrock requires starting the chat on Bedrock. The selected provider receives the conversation context and repository content the agent reads. This requires a Codex build with cross-provider routing support.

In a second terminal, run `npm run dev` and open the local URL Vite prints. The gateway listens on loopback and Vite proxies the browser requests. Agrippa snapshots the configured repository's current HEAD at gateway startup; each chat retains its original revision, and the agent can list and read regular text files from that commit.

Chats, streamed activity, and Codex thread data persist locally in a private per-repository directory under `~/.agrippa/web/`. Set `AGRIPPA_DATA_DIR` to choose a different location. These files contain conversation and repository-derived content; they are not encrypted by Agrippa. Reloading or restarting restores the chat and resumes its Codex thread. An interrupted run is marked as stopped; it is not automatically retried. Keep the saved Git revision and configured providers available to continue the chat. This local single-gateway file store is not an AWS deployment or multi-user storage.

Use the menu beside a recent chat to rename or permanently delete it. Deletion removes the chat's saved activity and its private Codex thread data; an active run must finish or be stopped first. While the agent is working, type a message and use Send guidance to steer the active turn, or use Stop to interrupt it. Guidance is saved only when Codex accepts it; if the run finishes first, the draft remains in the composer so it can be sent as a new message.

After a turn completes successfully, click the latest message to revise and resubmit it. Press Escape or click away to cancel. Agrippa forks the Codex conversation before that turn, retaining the earlier context. A turn containing mid-run guidance cannot currently be edited. Editing does not undo file changes, commands or other effects from the previous run, and the superseded transcript remains in the local chat data until the chat is deleted.

## Coding workspaces

For a new chat, choose **Code** and enter an absolute path to a local Git repository. Agrippa makes a private clone for that chat and copies the repository's current tracked changes and non-ignored untracked files into it. Ignored files and submodules are not included; repositories with submodules are currently rejected. The original working tree is not edited by the agent. Coding chats retain their workspace across gateway restarts, and deleting one permanently removes that workspace.

Coding chats use full host access: commands run without a sandbox or approval prompts and can access the computer's files and network, including the original repository. The agent starts in a private clone, but that clone is not a security boundary. Ask mode uses read-only repository tools. This is a local development setup, not a multi-user AWS isolation boundary. Agent command output is limited to 64 KiB per command in the activity view. Coding turns time out after 15 minutes.

Codex can request your input or approval during a turn. Questions and approval requests appear above the composer; respond there to let the agent continue. Only the decisions offered by Codex are shown. A pending request remains available if you refresh the page while the local gateway stays running. Stopping the turn, restarting the gateway, or a request resolving on its own makes it unavailable. Question answers marked secret are masked in Agrippa's interaction history; the answer is still sent to Codex and the model, which can include it in its own output.

Choose **Review changes** to inspect changed files and their diffs, including while the agent is working. Once the turn finishes, **Apply changes** checks that the reviewed diff is still current and applies it to the original repository. Conflicting changes are rejected; review the repository before trying again. Applying updates the review baseline, so subsequent agent changes can be reviewed separately. **Download patch** also saves a Git patch for manual use. Creating commits and pull requests from Agrippa is not available yet.

For a local smoke test of the real app-server protocol with a simulated Bedrock endpoint, run `AGRIPPA_CODEX_BIN=/absolute/path/to/codex node server/test/smoke.mjs`. It uses a synthetic repository and requires no AWS credentials.
