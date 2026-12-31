# Setup GitHub connection

1. Run `supabase/migrations/0003_github_connections.sql`, `0004_change_proposals.sql`, and `0005_github_workspace_restore.sql` after the provider-credential/rate-limit migrations (or run all migrations in ascending order).
2. Create a GitHub App and enable the user authorization (OAuth) flow. Set callback URL to `https://DOMAIN/api/github/callback` and turn off webhooks unless you separately configure one.
3. Configure these GitHub App **Repository permissions** according to the features you want to use:
   - **Metadata: Read-only** — required to list repositories available to the connected account.
   - **Contents: Read-only** — required for the Agent to list the repository tree and read source files. This is the minimum permission needed for repository investigation.
   - **Issues: Read-only** — required for the Open issues activity card.
   - **Pull requests: Read-only** — required for the Open pull requests activity card.
   - **Contents: Read and write** — required when approving and committing any Agent file operation (create, full overwrite, partial edit, or delete) to a separate `dokter-repo/*` branch.
   - **Pull requests: Read and write** — required only when creating a pull request from an approved working branch.
   Save the permission changes. For an App that is already installed, open the existing installation on GitHub and approve/review the requested permission update; merely saving the App configuration does not update an existing installation's grant.
4. Install the GitHub App only on the repositories you intend to use. The application lists repositories visible through the authenticated user's GitHub App installations. Verify that the target repository is selected in the installation.
5. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_APP_SLUG` in the server environment, then redeploy.
6. In Dokter Repo, open Repositories → Connect GitHub. If the same GitHub user is already connected, disconnect and reconnect after approving the permission update. Confirm that the intended repository appears, then reload the Agent page.

The current connection flow uses a GitHub App user authorization token; it is not a GitHub App installation-token exchange. Before repository reads, proposals, commits, or PRs, the server verifies that the selected repository appears in the installations and installation-repository listings accessible to that token. The application encrypts the token in the server database. The verified numeric GitHub account ID is also stored as a recovery key. If a visitor starts a new guest session on another device and reconnects the same GitHub account, Dokter Repo transfers their saved provider credentials and workspace records to the new guest ID. Disconnecting removes that recovery link.

File-operation flow: the Agent can list and read repository files, create new text files, overwrite the complete contents of an existing text file, replace a unique text section, or delete a file. The server stages those operations as one reviewed diff, persists it, issues a short-lived receipt bound to the authenticated user, repository, source branch, base SHA, and canonical diff hash, and atomically consumes the approval before creating a separate `dokter-repo/*` branch. The original branch is never updated. A failed GitHub write after consumption requires a fresh agent run; approvals are never replayed. Secret-bearing paths, workflow files, symlinks, binary files, and oversized files remain protected.

## Permission troubleshooting

The Agent reads repository content through GitHub's Contents / Git Trees APIs. If source files cannot be loaded, confirm **Contents: Read-only** at minimum and approve the permission update on the existing installation. The Agent's Repository activity cards use separate permissions: Issues and Pull requests read access. The API error handler now displays GitHub's `X-Accepted-GitHub-Permissions` response header when GitHub provides it, so the exact missing permission can be identified instead of always blaming Contents.
