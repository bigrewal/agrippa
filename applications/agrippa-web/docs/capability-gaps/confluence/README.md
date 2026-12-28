# Confluence Cloud search and citations

**Status.** Codex search, page lookup and citations are connected to the local Atlassian OAuth gateway. Permissions are fixture verified with two independent browser sessions.

## ISE implementation

`applications/shared/confluence_client.py` constructs `https://api.atlassian.com/ex/confluence/{cloudId}/wiki` for OAuth. It sends `GET /rest/api/content/search` relative to that base with `cql`, `limit` and `expand=body.storage,space,metadata.labels`. A text search uses `type = "page" AND text ~ "<query>"`. Results normalize to page ID, title, space key, excerpt, content and URL. The client strips HTML, truncates content to 2,000 characters and takes a 300-character excerpt. Legere uses `ChatEngine._build_cql` then `_query_confluence` with a five-result limit and the connected user's token. The ISE service also configures `CONFLUENCE_ENABLED` and `CONFLUENCE_BASE_URL`. The shared client supports Basic auth via `JIRA_SECRET_NAME`. Legere's user-facing path requires OAuth. The agent entry point is `tools/confluence_search.py`.

## Agrippa implementation

Codex uses CQL with the current [Confluence search endpoint](https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-search/) and reads current pages with the [v2 page endpoint](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page). It passes the user's selected site grant with both calls. Search results and exact reads carry a direct URL on that site. The gateway extracts bounded plain text from Confluence storage HTML.

The fixture verifies escaped search text, allowed and denied search and exact reads, citeable links, and browser-scoped chat history. [Connect and run the fixture](../../../README.md#atlassian-and-confluence).

ISE references are `applications/shared/confluence_client.py`, `applications/shared/chat_engine.py` and `applications/ai_agent/tools/confluence_search.py`.
