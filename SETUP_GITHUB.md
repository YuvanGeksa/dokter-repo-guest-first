# Setup GitHub connection

1. Run all migrations in `supabase/migrations/` in ascending order (`0001` through `0006`). Migration `0006` adds encrypted GitHub refresh-token storage and an atomic refresh lease.
2. Create a GitHub App and enable the user authorization (OAuth) flow. Set the callback URL to `https://DOMAIN/api/github/callback`. Turn off webhooks unless you separately configure one.
3. Configure the GitHub App **Repository permissions** according to the features you need:
   - **Metadata: Read-only** — list repositories available to the connected account.
   - **Contents: Read-only** — Agent repository tree and source-file reads.
   - **Issues: Read-only** — the Repository Pulse Open issues card.
   - **Pull requests: Read-only** — the Repository Pulse Open pull requests card.
   - **Contents: Read and write** — only required to commit a user-approved Agent proposal to a separate `dokter-repo/*` branch.
   - **Pull requests: Read and write** — only required when creating a pull request from an approved working branch.
4. Install the App only on the repositories intended to be available. Confirm the selected repository is included in the installation's repository access scope.
5. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_APP_SLUG` in the server environment, then deploy.
6. In Dokter Repo, open Repositories → Connect GitHub. The authorization request uses `offline_access` and PKCE; the server encrypts both access and rotating refresh tokens.
7. After the OAuth flow, confirm the intended repository appears and reload the Agent page. Existing connections created before refresh-token support should reconnect once to obtain refresh credentials.

## Fix `Issues (HTTP 403)` / `issues=read`

This is an external GitHub App permission issue. Dokter Repo cannot grant its own GitHub App additional permissions from source code or through a repository API request.

For the existing GitHub App:

1. Sign in to GitHub and open [GitHub Developer Settings → GitHub Apps](https://github.com/settings/apps).
2. Select the existing App used by Dokter Repo.
3. Open **Permissions & events**.
4. Under **Repository permissions**, find **Issues** and set it to **Read-only**. Do not grant write access just to display Repository Pulse.
5. Save the permission change.
6. Open the App's existing installation. You can reach the installation list from [GitHub Settings → Applications](https://github.com/settings/installations), then select **Configure** for the Dokter Repo App.
7. Review/approve the requested permission update for that installation. Saving the App's permission configuration alone does not update the grant already held by an existing installation.
8. Under **Repository access**, confirm the target repository is selected. If the App is configured for selected repositories, add the intended repository and save.
9. Return to Dokter Repo and use **Refresh** in Repository Pulse. Reconnect GitHub only if the existing authorization still does not reflect the approved installation permissions.

The Issues card calls the repository-scoped `GET /repos/{owner}/{repo}/issues` endpoint. GitHub's `issues=read` response header identifies the permission required by that endpoint; the HTTP 403 means the current token/installation could not satisfy that access. Pull Requests and Recent Commits are fetched independently and remain visible when Issues permission is unavailable. The API handler preserves GitHub's safe error details and request ID without exposing the access token. The Activity UI displays a short warning for partial failures; expand **Technical details and required permissions** to see the endpoint error, HTTP status, and exact App permission. A failed endpoint is shown as unavailable (`—`), never as zero issues/PRs/commits.

## Repository Pulse counts and HTTP 422

Repository Pulse uses repository-specific REST list endpoints for open pull requests, open issues, and recent commits; it no longer relies on GitHub Search API queries for issue/PR counts. The endpoint returns at most 100 open pull requests and at most 100 open issue/PR records, while commit activity is limited to the five most recent commits on the selected branch. GitHub's `Link` pagination header is inspected. If another page exists, Dokter Repo shows the exact count as unavailable (`—`) rather than treating the first page as the total or fetching every page.

GitHub Search API can return HTTP 422 when a `repo:` search qualifier references a repository unavailable to that authenticated search context, even when a separate installation check has listed the repository. The application no longer makes those Search API calls for Repository Pulse, removing that avoidable failure path. If a repository-scoped endpoint itself returns 422, the UI shows the endpoint-specific GitHub diagnostic; the original production request body/response was not available during this source update, so the historical 422 cannot be attributed more narrowly without its GitHub request ID and live response.

## Connection and authorization model

The current connection flow uses a GitHub App user authorization token; it is not a GitHub App installation-token exchange. The OAuth flow requests `offline_access` and uses PKCE. Expiring access and refresh tokens are encrypted in the server database; the access token is refreshed before its expiry, while a database lease prevents concurrent requests from consuming the same single-use refresh token. Refresh credentials expire and users must reconnect when the refresh token expires or authorization is revoked. Before repository reads, proposals, commits, or pull requests, the server verifies that the selected repository appears in the installations and installation-repository listings accessible to that token. The application encrypts the token material in the server database. The verified numeric GitHub account ID is also stored as a recovery key. Reconnecting the same account from a new guest session restores workspace records; it does not restore the old Supabase session. Disconnecting removes the recovery link.

The Agent's file-operation flow stages changes as a reviewed diff, persists the proposal, issues a short-lived receipt bound to the authenticated user, repository, source branch, base SHA, and canonical diff hash, and atomically consumes approval before a GitHub write. The original branch is not updated. Secret-bearing paths, workflow files, symlinks, binary files, and oversized files remain protected. See `IMPLEMENTATION_STATUS.md` for current verification state.
