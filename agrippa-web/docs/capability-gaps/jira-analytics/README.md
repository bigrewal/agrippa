# Jira sprint and delivery analytics

**Gap.** agrippa-web lacks Jira analytics. ISE-agrippa can resolve sprint patterns, collect bounded issue/worklog datasets and calculate delivery metrics with coverage.

## ISE implementation

Simple questions use chat Jira lookup. Deeper questions can route to EXPLORE. In `tools/jira_analytics.py`, `jira_find_sprints` resolves sprint wildcards from issue sprint fields (the implementation avoids the Agile board/sprint API). `jira_query_issues` uses paged enhanced JQL with tenant field discovery and builds a run-local `dataset_id`. Tools `jira_estimate_variance`, `jira_breakdown_compliance` and `jira_dataset_summary` read the dataset and calculate results deterministically. Variance is `(logged - estimate) / estimate` where both quantities are usable and the estimate is positive. Jira worklog visibility and page caps are part of the reported coverage.

## Build in agrippa-web

1. Build on [Jira reads](../jira/README.md). Discover and cache the Jira sprint/points field IDs per site, with configured overrides. Resolve sprint wildcard matches by reading sprint fields from a bounded sample or paged population and run an exact sprint JQL filter once the names are known. Page `/rest/api/3/search/jql` and retrieve complete worklogs for eligible issues when the analysis requires it, with a bounded follow-up budget.
2. Store `{datasetId,userId,runId,query,issues,coverage,expiresAt}` server-side. Keep the result rows out of model context except for bounded examples. Include issue count, caps hit and counts with missing, zero or inaccessible estimates/worklogs.
3. Implement server calculations by team, sprint, assignee or other authorized dimensions. Take the user's tolerance and task size limits as inputs. Calculate variance using consistent units and exclude unavailable/zero-denominator rows from that comparison. For breakdown compliance, use the actual linked children and report incomplete coverage if the required links or sizes are missing.
4. Register analytics tools for read-only runs or offer an analytics view with a query and group-by controls. Render metric tables with scope and coverage. Cite exemplar issues and provide reproducible JQL.

## Acceptance

Use a fixture with two sprints, positive/zero/missing estimates, incomplete worklog pagination and a story with two children. Verify grouping, arithmetic, the comparison denominator and reported exclusions. Test run-local dataset isolation and a capped search.

ISE references: `docs/JIRA_ANALYTICS.md`, `applications/shared/jira_analytics.py`, `applications/shared/jira_search_client.py`, `applications/ai_agent/tools/jira_analytics.py`, `applications/ai_agent/tools/_jira_run_cache.py`.
