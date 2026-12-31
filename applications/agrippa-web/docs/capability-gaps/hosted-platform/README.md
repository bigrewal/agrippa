# Hosted identity, isolation and AWS deployment

**Status.** The root Python CDK app reads public examples and private deployment overrides. The AWS stack runs authenticated chat and cited document extraction with one Fargate gateway and encrypted, retained EFS state. AgentCore V2 provides optional hosted coding. Hosted Jira, Confluence, Jama, CodeSense, GitHub and approved MCP tools use their configured credentials and access grants. See the [deployment runbook](../../../../../infrastructure/README.md).

## ISE implementation

The React UI uses Cognito sign-in against configured pools. API Gateway routes authorize JWTs and restrict source IPs in ISE deployments. The separate Legere Function URL checks source IP and validates Cognito JWTs inside the handler. Service-specific Lambdas own APIs. DynamoDB stores tickets, documents, chat, OAuth grants and proposals. Async work uses SQS and ECS Fargate. CDK provisions the network, services, OpenSearch, UI and pipeline. The UI is hosted on S3/CloudFront. Different roles cover gateway, workers and write services. Pipeline stages provide dev/prod deployment and gates.

## Shared rollout work

1. Package the Vite build and host the assets behind CloudFront or the chosen organizational gateway. Put the API behind TLS and server-verified sign-in. Protect every session, ticket, repo and integration route with resolved identity and authorization. The Atlassian and Teams callbacks require their own protocol checks as described in their guides. In shared deployments enforce server-side admin permissions and cookie origin/CSRF protections where applicable.
2. Separate `server/local.mjs` responsibilities into the authenticated application API, queue-backed run service, credentialed connectors and privileged approval/execution services. Preserve current event DTOs so the React components can consume the same run state. Place chat/session metadata in an owner-scoped store, workspaces/artifacts in private storage and per-run logs in the logging service. Resume from durable run state rather than from in-memory handles.
3. Run Code mode in disposable isolated jobs with scoped volumes and credentials, separate from the API and OAuth/token storage. Enforce repo permissions even when clients bypass the UI. Provide only the tool/data access each job needs. Keep cloud and GitHub write secrets with the corresponding execution services. Add budgets, deadlines and cancellation to run lifecycle.
4. Put hosted resources in reviewed IaC by environment. Configure OIDC callback/CORS origins, queues and dead-letter handling, retention, backups, secrets and telemetry. Preserve the loopback entry point for local development. Migrate local data explicitly if needed and verify owner mapping before import.

## Acceptance

Validate invalid and expired tokens, tenant/user separation, admin checks, API access around the browser and restoration after worker termination. Verify a Code worker cannot read another workspace or connector secrets and cannot call the write service directly. Deploy an isolated fixture environment and run one read and one reviewed write.

ISE references: `app.py`, `applications/ui/src/data/Auth.js`, `applications/legere_chat/auth.py`, `infrastructure/app_stacks/ui_stack.py`, `infrastructure/app_stacks/shared_network_stack.py`, `infrastructure/pipeline/pipeline_stack.py`, `docs/OPERATIONS.md`.
