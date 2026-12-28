# Jira sprint and delivery analytics

**Status.** Tickets → Analytics is connected to the local gateway. The Jira Cloud fixture and release Codex binary cover the workflow on a simulated Bedrock endpoint. A live Jira Cloud site still needs verification.

## Reporting

- The gateway resolves numeric sprint IDs from a bounded scan of a project's visible issues and loads up to 60 matching issues. The all-sprints view counts an issue once under its latest visible sprint.
- Variance uses the original estimate and all visible lifetime worklogs that agree with Jira's issue total. Missing or zero estimates and incomplete or unavailable worklogs are reported separately. Group variance is weighted by original estimate.
- Breakdown uses direct children. A parent passes when it has at least one child and all child estimates are positive and within the selected limit. Incomplete child results and subtask rows are excluded from this check.
- Snapshots expire after 30 minutes or a gateway restart. Changing grouping or thresholds reads the same snapshot. Codex receives precomputed metrics, coverage, and a bounded set of issue-key examples.
- The local preview uses the configured gateway Jira account. Hosted per-user access depends on [Atlassian OAuth](../atlassian-oauth/README.md).

Run the fixture from `applications/agrippa-web` with `AGRIPPA_CODEX_BIN` set to the release binary.

```sh
node server/test/jira-analytics.mjs
```

ISE references are `applications/shared/jira_analytics.py` and `applications/ai_agent/tools/jira_analytics.py`.
