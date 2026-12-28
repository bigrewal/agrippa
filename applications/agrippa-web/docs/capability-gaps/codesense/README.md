# CodeSense repository questions

**Status.** CodeSense is available to Codex in local and hosted repository chats. The hosted gateway checks the signed caller’s repository grant and binds the query to the configured index. Browser and gateway fixtures cover lookup, denied access, revocation, and checkout fallback. Live AWS access and ingest automation remain pending. The [OpenSearch code index](../code-index/README.md) is a separate integration.

## ISE implementation

`applications/shared/codesense_client.py` uses `CODESENSE_ENABLED`, `CODESENSE_API_URL`, `CODESENSE_REGION`, `CODESENSE_SECRET_NAME` and optional `CODESENSE_LAMBDA_NAME`. For HTTP, sign requests with IAM SigV4 for service `execute-api` in the CodeSense region and include `x-api-key` from the Secrets Manager JSON field `api_key`. Grant the calling role `execute-api:Invoke` for the service routes and allow it in CodeSense's API Gateway resource policy. Give the role secret access in Agrippa's environment. An API key alone is insufficient.

| Operation | ISE request and response |
| --- | --- |
| Discover | `GET /svc/repos`. Accepts `{repos:string[]}` or a string array. The client caches a successful list for five minutes. |
| Ask | `POST /svc/stateless/chat` with `{message,repo_name}`. Normalizes `response` or `message` to an answer. |
| Ask via Lambda | When configured, synchronously invokes the target with an API Gateway-shaped event (`httpMethod: POST`, `resource: /svc/stateless/chat`, `requestContext.resourcePath` and JSON-string `body`). Unwraps `FunctionError`, `statusCode` and `body`. Provision `lambda:InvokeFunction` and cross-account resource permissions if needed. |

The Lambda route avoids the HTTP gateway timeout. The configured transport is selected up front, so a Lambda invocation error does not automatically retry over HTTP. Repo discovery still uses HTTP. The shared chat selects a repo from the ingested set based on an explicit code filter or the query. The agent's `query_codesense` tool is in `tools/codesense.py`. On the ingest side, S3 zip events can be forwarded via EventBridge and SNS to the CodeSense SQS consumer and its repository analysis worker.

## Agrippa read path

- `query_codesense` is available in new chats for the gateway repository after [gateway configuration](../../../README.md#codesense-repository-questions). The gateway checks that the exact configured index is in the cached catalog and rejects questions targeting a different index.
- The tool returns an indexed answer and file citations when provided. Codex can verify findings against the checkout, which may represent a different revision from the index.
- The HTTP and Lambda transports follow the ISE contract. The AWS fixtures cover Secrets Manager, IAM signing scope and usage-plan key headers, catalog cache expiry, index authorization, Lambda errors, fallback to the checkout, and interrupting a query. To run the tests, set `AGRIPPA_CODEX_BIN` to the release binary and run `node server/test/codesense.mjs` from the web app. Add `--preview` for an isolated fixture browser session.

ISE references are `applications/shared/codesense_client.py`, `applications/shared/chat_engine.py`, `applications/ai_agent/tools/codesense.py` and `docs/CODESENSE_INTEGRATION.md`.
