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

For a local smoke test of the real app-server protocol with a simulated Bedrock endpoint, run `AGRIPPA_CODEX_BIN=/absolute/path/to/codex node server/test/smoke.mjs`. It uses a synthetic repository and requires no AWS credentials.
