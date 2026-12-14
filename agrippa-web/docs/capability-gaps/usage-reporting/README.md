# Model cost and usage reporting

**Gap.** agrippa-web exposes model choices and local turn events. ISE-agrippa aggregates invocation, token and estimated cost data across products and model clients.

## ISE implementation

`shared/cost_tracker.py` sets request cost context (`entity_id`, `user_id`, `feature`), emits structured `cost_event` records and accumulates token/cost counters in DynamoDB where configured. A model call is attributed to the served model using prices from the catalog, feed or defaults. `usage_metrics.py` and CloudWatch queries feed operational summaries. The cost dashboard is admin-only in the UI and the model gateway records per-client usage.

## Build in agrippa-web

1. Capture provider usage per model invocation if the upstream exposes it. For Codex-only calls, use only counters emitted by the app-server or recorded provider telemetry. Mark unavailable usage explicitly and avoid guessing input/output split from visible text.
2. Store `{invocationId,turnId,owner,feature,requestedModel,servedModel,inputTokens,outputTokens,pricingVersion,estimatedCost,outcome}`. Use a unique invocation key for idempotency. Attribute fallback attempts separately and include cache or reasoning categories when the provider reports them. Keep estimates distinct from billed totals.
3. Add server-side owner/admin views with filters for date, feature and model. Restrict per-client and cross-user aggregates by role. Price against a versioned model catalog so historical totals remain explainable. Attach a per-run cost badge when usable counters exist.

## Acceptance

Replay one invocation event, run a fixture fallback with two attempts and compare the dashboard to raw events. Verify unknown usage remains unknown and a non-admin cannot access another user's detail.

ISE references: `applications/shared/cost_tracker.py`, `applications/shared/usage_metrics.py`, `applications/ui/src/components/CostDashboard/index.js`, `docs/OPERATIONS.md`.
