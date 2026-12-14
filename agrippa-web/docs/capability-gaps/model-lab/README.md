# Model Lab, catalog and capability-based fallback

**Gap.** agrippa-web already has Bedrock, Anthropic and xAI provider selection. ISE-agrippa adds a persisted model catalog, proficiency probes, benchmark evals, capability transforms and role-based fallback.

## ISE implementation

ISE seeds a DynamoDB catalog from CDK and updates it via `model_admin_api`. Entries include provider/model ID, label, priority, enabled state, allowed/qualified roles, tested capability flags, price and profile. The catalog store uses an optimistic version for administrative edits/reordering. `model_probe` measures model behavior across text, streaming, structured output, tools and multi-turn samples. `model_eval` scores datasets/fixture tasks across selected models and records the served model, outcome and cost. `shared/bedrock_client.py` adapts requests with catalog profiles, selects by role and falls through a compatible chain. Explicit model choices can lead that chain. The served model may differ on fallback. `model_price_sync` refreshes feed prices with alias matching and held changes for review.

## Build in agrippa-web

1. Add a server-side catalog backing `server/provider.mjs`. Use a seed compatible with existing provider env settings and preserve the currently configured defaults where no persisted entry exists. Each entry can distinguish provider, upstream model, alias, role eligibility, capabilities, price, enabled status and priority.
2. Implement catalog reads plus admin-only versioned upsert, enable/disable and reorder actions. Build the models view with editable metadata, probe evidence and history. Keep browser requests free of credential references beyond connector identifiers.
3. Add a probe worker with bounded time/token budgets and known expected outputs for each capability. Store raw observation, interpreted profile, run ID and slot limits. Add fixture evals with explicit scoring and reproducible inputs. Promote a tested profile separately from running a probe.
4. Resolve a role and ordered chain when starting a turn or task. Apply compatible request limits and transforms. In the existing Codex path, use provider switching only within the app-server's supported thread boundaries. An incompatible provider requires a new thread or an explicit fresh run. Surface the served model and persist usage for each attempt. Avoid retrying a partially executed side-effecting tool turn as if it had never started.

## Acceptance

Probe an adapter with a deliberate capability failure, attempt a stale catalog edit, disable the default model and test compatible fallback on a fixture throttling response. Check that the served model and failed attempt are distinguishable in telemetry. Confirm a supported existing provider can still start a chat.

ISE references: `docs/MODEL_HANDLING.md`, `applications/model_admin_api/lambda_function.py`, `applications/model_admin_api/catalog_store.py`, `applications/model_probe/runner.py`, `applications/model_eval/runner.py`, `applications/model_price_sync/lambda_function.py`, `applications/shared/bedrock_client.py`.
