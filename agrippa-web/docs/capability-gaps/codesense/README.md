# CodeSense repository questions

**Gap.** agrippa-web reads the configured Git snapshot or a coding workspace. ISE-agrippa also calls CodeSense, an independent service that builds repository-specific code understanding. The [OpenSearch code index](../code-index/README.md) is a separate integration.

## ISE implementation

`applications/shared/codesense_client.py` uses `CODESENSE_ENABLED`, `CODESENSE_API_URL`, `CODESENSE_REGION`, `CODESENSE_SECRET_NAME` and optional `CODESENSE_LAMBDA_NAME`. For HTTP, sign requests with IAM SigV4 for service `execute-api` in the CodeSense region and include `x-api-key` from the Secrets Manager JSON field `api_key`. Grant the calling role `execute-api:Invoke` for the service routes and allow it in CodeSense's API Gateway resource policy. Give the role secret access in Agrippa's environment. An API key alone is insufficient.

| Operation | ISE request and response |
| --- | --- |
| Discover | `GET /svc/repos`. Accepts `{repos:string[]}` or a string array. The client caches a successful list for five minutes. |
| Ask | `POST /svc/stateless/chat` with `{message,repo_name}`. Normalizes `response` or `message` to an answer. |
| Ask via Lambda | When configured, synchronously invokes the target with an API Gateway-shaped event (`httpMethod: POST`, `resource: /svc/stateless/chat`, `requestContext.resourcePath` and JSON-string `body`). Unwraps `FunctionError`, `statusCode` and `body`. Provision `lambda:InvokeFunction` and cross-account resource permissions if needed. |

The Lambda route avoids the HTTP gateway timeout. The configured transport is selected up front, so a Lambda invocation error does not automatically retry over HTTP. Repo discovery still uses HTTP. The shared chat selects a repo from the ingested set based on an explicit code filter or the query. The agent's `query_codesense` tool is in `tools/codesense.py`. On the ingest side, S3 zip events can be forwarded via EventBridge and SNS to the CodeSense SQS consumer and its repository analysis worker.

## Build in agrippa-web

1. Obtain the environment's service URL, region, caller role, usage-plan key and optional function ARN. Add a server-only CodeSense client and test it against recorded fixture responses. Use the AWS SDK credential chain and SigV4 signer with the exact path, headers and encoded body sent over the wire.
2. Intersect the discovered catalog with the repositories authorized for the calling user or workspace. For a new chat use the current repository when it matches an ingested name. Ask the user to select a repository if the match is ambiguous. Cache only the service catalog and apply the user's access filter separately.
3. Add `query_codesense({repo_name,question})` to the appropriate Codex threads in `server/local.mjs` and, optionally, to the [Legere source selector](../legere-chat/README.md). Bound question/result sizes and use an integration deadline within the parent run deadline. Return repo, answer and available citations, with a separate error for unindexed repos or an unavailable service.
4. If repositories are already ingested, ship the read path first. For ingestion parity, add the [zip event pipeline](../code-index/README.md), subscribe the CodeSense queue and configure the repository access its own analysis worker needs.

## Acceptance

Test list cache expiry, rejection before querying a disallowed or unindexed repo, response envelope normalization, HTTP errors and Lambda errors. Verify one authorized test repo in the target environment with a question that has a known answer, and check that CodeSense's credentials never reach the browser or tool output.

ISE references: `applications/shared/codesense_client.py`, `applications/shared/chat_engine.py`, `applications/ai_agent/tools/codesense.py`, `docs/CODESENSE_INTEGRATION.md`, `infrastructure/app_stacks/indexer_stack.py`.
