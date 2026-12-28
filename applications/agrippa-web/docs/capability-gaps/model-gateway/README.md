# Model API for other services

**Gap.** agrippa-web's model selection operates inside Codex chat. ISE-agrippa also offers a machine-to-machine model API, catalog and authenticated playground.

## ISE implementation

`POST /models/v1/messages` accepts an Anthropic-shaped request with `messages`, optional `system`, `tools`, `model`, `role`, `fallback` and generation options. Its normalized response is `{id,model,content,stop_reason,usage}` with the served model. `GET /models/v1/models` lists callable IDs and capabilities. Each service gets its own Cognito OAuth2 client-credentials scope, API key and usage plan. User sessions use `/models/playground/messages` and `/models/playground/models` instead, with lower limits and user attribution. `/models/usage` exposes per-client request/cost counters to the UI. The Lambda calls the shared Bedrock client.

## Build in agrippa-web

1. Choose a service backend that can invoke models directly. Reuse the ISE Lambda and catalog service for protocol parity or create adapters that normalize model inputs and responses across the supported deployment providers. Keep gateway calls independent of Codex workspace state and host tools.
2. Add per-client scopes, identity, key, model access list, limits and quota. Map token client and key to the same service identity. Reject browser user tokens on the service routes. Validate message schema, model selection, tool schemas and requested output size. The gateway can return a model's tool-call block for the client to handle.
3. Add an independent user playground route that derives the caller from hosted sign-in and caps body size and output. Populate models from the enabled [catalog](../model-lab/README.md). Include upstream timeout/throttling errors and actual served model in client contract tests.
4. Persist per-client usage for [cost reporting](../usage-reporting/README.md). Publish one fixture request and response in the API docs and onboard a test service with its own scoped token and rate plan.

## Acceptance

Use two clients with different grants. Verify mismatched token/key pairs, user tokens and over-limit requests are rejected. Simulate fallback and confirm the response and meter show the actual served model. Verify the playground uses user identity and separate limits.

ISE references: `docs/MODEL_GATEWAY.md`, `applications/model_gateway/lambda_function.py`, `infrastructure/app_stacks/model_gateway_stack.py`, `applications/ui/src/data/ModelGatewayAPI.js`.
