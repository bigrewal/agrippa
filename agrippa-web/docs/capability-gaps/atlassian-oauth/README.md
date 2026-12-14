# Per-user Atlassian connection

**Gap.** agrippa-web uses one Jira Cloud email and API token supplied to its local gateway. ISE-agrippa lets each signed-in user connect Atlassian once for both Jira and Confluence and scopes searches to what that user can see.

## ISE implementation

`applications/atlassian_oauth/lambda_function.py` exposes `GET /auth/atlassian/initiate`, `GET /auth/atlassian/callback`, `GET /auth/atlassian/status` and `POST /auth/atlassian/disconnect`. Agrippa's Cognito identity determines the token owner. The callback is public and identifies the owner via a random state record with a ten-minute lifetime. It exchanges the code at `https://auth.atlassian.com/oauth/token` and calls `https://api.atlassian.com/oauth/token/accessible-resources`. ISE takes the first returned resource, stores the token, cloud ID, expiry and scopes in DynamoDB, and redirects to the UI. The checked-in flow requests no refresh token. The user reconnects at expiry or after a scope change.

The app registration must match `ATLASSIAN_CALLBACK_URL` exactly. The Lambda uses `ATLASSIAN_OAUTH_SECRET_NAME` for `client_id` and `client_secret`, `ATLASSIAN_TOKENS_TABLE_NAME` for user and state records, and `UI_BASE_URL` for the return location. The scopes are `read:jira-work`, `write:jira-work`, `read:confluence-content.all` and `search:confluence`. Enable the scopes in the Atlassian app as well as the authorize request. See `applications/shared/atlassian_scopes.py` and `applications/shared/atlassian_oauth_client.py`.

## Build in agrippa-web

1. Start with [hosted identity](../hosted-platform/README.md) for a shared deployment. Put the OAuth routes in the trusted gateway. Derive the owner from the verified session and key connection records by stable application user ID. Keep token access behind a server-only adapter. A local prototype can use a private store under `AGRIPPA_DATA_DIR` with an explicit single local identity.
2. Store `state → {ownerId, expiresAt, returnPath}` before sending the browser to `https://auth.atlassian.com/authorize`. Include `audience=api.atlassian.com`, `response_type=code`, `prompt=consent`, callback, scopes and state. Redeem the nonce in one conditional operation. The ISE implementation reads then deletes it, so use an atomic claim when porting it. Redirect only to an application-controlled URL.
3. After the code exchange, select the configured Atlassian site from accessible resources, or let the user choose among sites. This avoids ambiguity in the ISE first-resource default. Verify the required scopes and store `{ownerId, cloudId, siteUrl, accessToken, expiresAt, scopes}`. Never return the token in the status reply. Return a connection state such as `connected`, `expired`, `scope_missing` or `disconnected`.
4. Render Connect, Reconnect and Disconnect in `src/app/Workspace.tsx` or in an integrations settings view. Add a connection prompt when a Jira or Confluence tool needs consent. Pass only the authenticated caller identity to tool handlers. The client attaches a bearer token server side and uses the per-product cloud ID route. Disconnect deletes the stored grant and invalidates cached clients.
5. Keep `AGRIPPA_JIRA_*` as an explicit local create configuration if needed. For per-user searches, return a connect-required result when the caller has no valid grant. Automatic fallback to the gateway account would change the caller's permissions.

## Acceptance

Stub authorize, token and accessible-resources endpoints. Verify consent, replay and expiry rejection, site matching, wrong/missing scopes, disconnect and separation between two users. With a test Atlassian site, verify users with different Jira project and Confluence page permissions get different results.

ISE references: `applications/atlassian_oauth/lambda_function.py`, `applications/shared/atlassian_oauth_client.py`, `applications/shared/atlassian_scopes.py`, `applications/ui/src/components/AtlassianBanner/index.js`, `docs/API_REFERENCE.md`.
