# Confluence Cloud search and citations

**Gap.** agrippa-web has repository and Jira draft tools. ISE-agrippa can retrieve Confluence pages in Legere chat and in the agent.

## ISE implementation

`applications/shared/confluence_client.py` constructs `https://api.atlassian.com/ex/confluence/{cloudId}/wiki` for OAuth. It sends `GET /rest/api/content/search` relative to that base with `cql`, `limit` and `expand=body.storage,space,metadata.labels`. A text search uses `type = "page" AND text ~ "<query>"`. Results normalize to page ID, title, space key, excerpt, content and URL. The client strips HTML, truncates content to 2,000 characters and takes a 300-character excerpt. Legere uses `ChatEngine._build_cql` then `_query_confluence` with a five-result limit and the connected user's token. The ISE service also configures `CONFLUENCE_ENABLED` and `CONFLUENCE_BASE_URL`. The shared client supports Basic auth via `JIRA_SECRET_NAME`. Legere's user-facing path requires OAuth. The agent entry point is `tools/confluence_search.py`.

## Build in agrippa-web

1. Implement [Atlassian OAuth](../atlassian-oauth/README.md) and grant `search:confluence` plus `read:confluence-content.all` in the app registration. Configure the target site and an integration enable switch. Keep consumer tenant and site metadata separate from OAuth gateway URLs.
2. Add `server/confluence.mjs` with `searchPages({userId,query,spaceKey,limit})`. Build escaped CQL on the server and use query parameters. Bound the total response size and request time. Extract plain text from storage HTML. For citations, use trusted site metadata plus the vendor-provided web UI path when available, falling back to `{siteUrl}/wiki/pages/{pageId}`. Distinguish zero results, missing consent, insufficient permissions and upstream failures.
3. Register a read-only Codex dynamic tool in `server/local.mjs` with text query, optional space and bounded limit. Include the title, excerpt and page URL in tool results. Add a Confluence source toggle or set an explicit policy controlling which chats may query it. Render source links in chat. [Legere retrieval](../legere-chat/README.md) describes combining results with other sources.
4. Associate responses and any cache with the requesting user's identity, site and access context. Treat page HTML and extracted text as retrieved data. Only the user and application define tool permissions.

## Acceptance

Use a fixture containing structured storage HTML and a page with a relative web link. Verify escaping of quotes in CQL, attribution, the limit, expired grants and two users with different page permissions. Ask a question whose answer is confined to a fixture page and check that the answer links to it.

ISE references: `applications/shared/confluence_client.py`, `applications/shared/chat_engine.py`, `applications/ai_agent/tools/confluence_search.py`.
