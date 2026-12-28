# CloudWatch log investigation

**Gap.** agrippa-web has app-server activity and coding output. ISE-agrippa provides a read-only CloudWatch Logs Insights integration for diagnosing observed application errors, with repository context to find log groups.

## ISE implementation

`clients/cloudwatch_client.py` wraps `StartQuery`, `GetQueryResults` and log-group discovery. It bounds polling and supports error summaries and trace/correlation ID searches. `tools/cloudwatch.py` exposes `get_log_groups`, `query_logs`, `search_logs`, `get_error_summary` and `trace_by_correlation_id`. `tools/log_group_discovery.py` uses repository/index context to identify likely groups. The CDK grants query access to environment-specific log-group paths and supporting read actions in `tickets_stack.py`.

## Build in agrippa-web

1. Configure AWS region and a read-only role for the approved account and log groups. Add a server-side mapping from authorized repo/service to log groups. Code index hints can suggest a group, but validate each selected group against a server-side allowlist before calling CloudWatch.
2. Implement `queryLogs({service,start,end,query,limit})` and narrower templates for error summaries and correlation IDs. Call `StartQuery` with selected groups and bounded time ranges. Poll `GetQueryResults` to a deadline using bounded backoff. Preserve status, truncation and partial data indicators. If supporting cancellation, grant and call `StopQuery` scoped to active jobs as supported by the integration.
3. Register read-only tools for log analysis. Return structured timestamps, messages, service, query ID and the query scope. Redact credentials and sensitive payloads before adding data to model context. Cite related code paths where available through the [code index](../code-index/README.md).
4. Show source account/environment and time window in each result. Store query IDs and usage metadata for audit instead of retaining full production log bodies by default.

## Acceptance

Query a test log group containing a known error and correlation ID. Verify a disallowed group causes no AWS query, time ranges are bounded, partial/failed runs have a distinct state, and secret-like fixture values are redacted before reaching chat.

ISE references: `applications/ai_agent/clients/cloudwatch_client.py`, `applications/ai_agent/tools/cloudwatch.py`, `applications/ai_agent/tools/log_group_discovery.py`, `infrastructure/app_stacks/tickets_stack.py`.
