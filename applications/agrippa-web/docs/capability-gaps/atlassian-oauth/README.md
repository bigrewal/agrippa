# Per-user Atlassian connection

**Status.** The local gateway supports browser-scoped Atlassian consent, exact callback checks, explicit site choice and disconnect. The Confluence tools use this grant. Existing Jira paths still use the separately configured Jira Cloud account.

## ISE implementation

`applications/atlassian_oauth/lambda_function.py` exposes `GET /auth/atlassian/initiate`, `GET /auth/atlassian/callback`, `GET /auth/atlassian/status` and `POST /auth/atlassian/disconnect`. Agrippa's Cognito identity determines the token owner. The callback is public and identifies the owner via a random state record with a ten-minute lifetime. It exchanges the code at `https://auth.atlassian.com/oauth/token` and calls `https://api.atlassian.com/oauth/token/accessible-resources`. ISE takes the first returned resource, stores the token, cloud ID, expiry and scopes in DynamoDB, and redirects to the UI. The checked-in flow requests no refresh token. The user reconnects at expiry or after a scope change.

The app registration must match `ATLASSIAN_CALLBACK_URL` exactly. The Lambda uses `ATLASSIAN_OAUTH_SECRET_NAME` for `client_id` and `client_secret`, `ATLASSIAN_TOKENS_TABLE_NAME` for user and state records, and `UI_BASE_URL` for the return location. The scopes are `read:jira-work`, `write:jira-work`, `read:confluence-content.all` and `search:confluence`. Enable the scopes in the Atlassian app as well as the authorize request. See `applications/shared/atlassian_scopes.py` and `applications/shared/atlassian_oauth_client.py`.

## Local and hosted scope

- The gateway binds each one-use OAuth state to the initiating browser cookie and consumes it before exchanging the code. The browser receives site choices and connection status. Tokens stay in gateway memory.
- The current grants expire and require reconnect. The gateway requests read-only Confluence and Jira scopes. A shared deployment needs verified Agrippa identity, owner-scoped storage and isolated workers before enabling the connection.
- The release Codex fixture verifies two users' permission differences, cross-browser isolation, nonce replay rejection, site selection, expiry, and disconnect. [Gateway configuration](../../../README.md#atlassian-and-confluence).

ISE references are `applications/atlassian_oauth/lambda_function.py`, `applications/shared/atlassian_oauth_client.py` and `applications/shared/atlassian_scopes.py`.
