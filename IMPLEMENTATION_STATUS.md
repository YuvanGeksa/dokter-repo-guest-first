# Dokter Repo — implementation and verification status

## Latest continuation — guest-first auth and iOS-inspired UX (29 December 2026)

This section records the newest requested changes and supersedes older authentication/UI descriptions below where they conflict.

- Removed the email/password login and registration flow. `/login` now redirects to `/dashboard`; the app provisions a Supabase Anonymous Auth user automatically in middleware.
- Existing verified Supabase `user.id` ownership remains the basis for provider credentials, GitHub connections, rate limits, and repository change proposals. API handlers continue to derive ownership from `auth.getUser()`, never from a browser-supplied user ID.
- Added `/setup` guidance for missing Supabase configuration or disabled anonymous sign-ins. The Supabase project must enable **Allow anonymous sign-ins**.
- Added `0005_github_workspace_restore.sql`. The GitHub OAuth callback verifies the numeric GitHub account ID and uses it as a recovery key. Reconnecting the same account from a new guest session moves saved provider credentials, GitHub connection, and proposal history to that new guest ID. Pending/approved proposals are invalidated because the approval receipt was bound to the old ID. Rate limits are reset for the new session.
- GitHub recovery restores data, not the old Supabase session. A user must reconnect GitHub on each new browser/device. Disconnecting GitHub removes the recovery mapping. This flow still requires live OAuth/database testing.
- Updated dashboard/settings copy, desktop navigation, and the mobile floating tab bar. Styling now uses a more restrained iOS-inspired dark Liquid Glass treatment, spring transitions, safe-area padding, and reduced-motion/transparency fallbacks.
- Updated README, PRD, `SETUP_AUTH.md`, and `SETUP_GITHUB.md` for the new authentication direction. The current middleware does not yet render CAPTCHA or pass a `captchaToken`; add this before enabling a Supabase CAPTCHA challenge or treating anonymous sessions as production-safe. A scheduled stale-guest cleanup policy is also pending.
- Source syntax check: 53 TypeScript/TSX files transpiled with 0 syntax diagnostics. Full lint, typecheck, tests, and production build are not claimed because the uploaded archive has no installed dependencies in this environment. Migration execution and live Supabase/GitHub OAuth restoration are not verified.


**Base archive:** `dokter-repo-agent.zip` (Phase 6 continuation supplied for this task)  
**Product specification:** `PRD.md`, v1.0.0  
**Status:** Engineering continuation with targeted security fixes. **Not a production-ready release.**

## 1. Executive result

The supplied Phase 6 project structure was preserved. The code was audited against the PRD and the previous status document; the changes below are targeted additions to the existing Next.js App Router application, not a rewrite.

The most important change is the repository write trust boundary: the browser can no longer submit the file contents to commit. Proposed changes are persisted server-side, canonicalized and hashed, approved through a short-lived HMAC receipt, revalidated against GitHub, and atomically consumed before a GitHub write. Repository access is now checked against repositories actually exposed by the GitHub App installations visible to the user's GitHub App user token; merely being public/readable is not treated as sufficient authorization.

**Completed in code:** server-side proposal persistence, approval binding, one-shot status transitions, repository-installation checks, reviewed-file/base-SHA revalidation, isolated working-branch commit flow, PR source/target checks, provider adapter gap closure for Anthropic, bounded agent tools, and a test-runner/CI configuration.

**Not verified:** full dependency installation, lint, TypeScript typecheck, the automated test suite, production build, Supabase migration execution, and live GitHub/Supabase/provider operations. The package registry was unavailable during this run. This document deliberately does not describe the application as complete or production-ready.

## 2. What was inspected

- Extracted and inspected the uploaded Phase 6 ZIP and its project structure, including app routes/pages, components, `lib` modules, SQL migrations, configuration, docs, public assets, and existing tests. The archive contained a `node_modules` directory skeleton with **zero regular files** plus a TypeScript build-info cache; neither is included in the final package.
- Read the supplied `PRD.md` and the original `IMPLEMENTATION_STATUS.md`.
- Compared the previous implementation notes against the actual route handlers and UI requests; the original status document did not describe every gap in the actual code.
- Reviewed the existing dependency manifest/lockfile, TypeScript configuration, ESLint configuration, GitHub Actions workflow, and `.env.example`.
- No `CLAUDE_HANDOFF.md` was present in the supplied ZIP, although the PRD's implementation instructions refer to it. No missing handoff content was inferred or fabricated.

## 3. PRD traceability

| PRD area | Current implementation state | Evidence / limitation |
|---|---|---|
| Product principles: free/open source direction, BYOK, provider-neutral, human approval | Partially implemented | Existing app and provider-key architecture retained. No final OSI license decision; MIT file is explicitly only a candidate. |
| Responsive Dark Liquid Glass UI and main screens | Partially implemented | Dashboard, repositories, agent, activity, settings, shared shell and styling exist. Mobile/device and accessibility acceptance testing was not run. |
| Supabase Anonymous Auth and protected routes | Implemented in code; live unverified | Middleware creates a guest identity using `signInAnonymously()`; server routes derive `user.id` from `getUser()`. Requires anonymous sign-ins enabled in Supabase. |
| Encrypted BYOK | Implemented in code; live unverified | AES-256-GCM server module; plaintext is not returned after save; provider rows are user-scoped through server-authenticated ownership and server-only service-role calls. Requires a separate 32-byte `BYOK_ENCRYPTION_KEY_BASE64`. Key rotation/recovery workflow is not automated. |
| GitHub connection | Partial; live unverified | Current flow is GitHub App user authorization (OAuth) and stores the token encrypted. It does **not** exchange installation tokens. Setup docs describe the current flow and required permissions. |
| Authorized repository list and repository APIs | Implemented in code; live unverified | Repository list derives from visible GitHub App installations. New `hasInstalledRepositoryAccess()` checks each selected repository against paginated installation repository lists before repository reads, agent work, proposal approval or writes. Pagination is intentionally bounded at 20 pages of 100 and fails closed above that. |
| Repository explorer / read context | Partially implemented | Branches, tree, blobs and commit history plus bounded agent read/search tools exist. No full-text GitHub search API, CI workflow/log reader or complete repository intelligence dashboard. |
| Agent loop / provider adapters | Partially implemented | Gemini, OpenAI-compatible, DeepSeek and Anthropic adapters are registered. Iterations are capped at 8 turns, tool calls at 8 total, and the run has a time budget. Capability checks are regex/model-family heuristics, not a complete live capability registry with guaranteed context-window metadata. |
| Gemini model selection and automatic/manual routing | Implemented in source; live provider unverified | Gemini is pinned to `gemini-3.5-flash-lite` only. Discovery verifies only that model with `models.get`; automatic mode can try another configured provider only when its key exists. Actual project quota and live tool-call execution remain unverified. |
| Diff review / explicit approval | Implemented in code; live unverified | UI asks for an explicit approval action and displays the proposed changes. Server-side proposal and receipt binding are described below. No browser-controlled file contents are accepted by the commit action. |
| Commit to a working branch | Implemented in code; live unverified | Changes are created from the immutable reviewed base into a random `dokter-repo/*` branch. The original/source branch is not updated. GitHub write permissions and real API behavior were not exercised. |
| Pull Request creation | Implemented in code; live unverified | Validates source branch head, target branch existence, target branch name, and proposal state before opening PR. Real PR creation was not exercised. |
| Activity/task history | Not complete | The Activity page remains an honest placeholder. Persistent conversation/task history and a complete audit feed are not implemented. Approval lifecycle state is persisted in `change_proposals`. |
| Repository health / heuristic secret scanning | Partial | Read/write path checks and secret-file/value heuristics exist. This is not a dedicated secret scanner and should not be described as comprehensive security scanning. |
| CI status and workflow logs | Not complete | No complete GitHub Actions run/log inspection module or CI status reporting feature. The repository's own GitHub Actions workflow was added/updated, but was not run in GitHub during this task. |
| Advanced refraction, WebGL, haptics, geometry morphing | Not verified / deferred | Existing visual styling remains. No claim of physical refraction or guaranteed browser haptics. |
| Branding assets and metadata | Partial | Neutral placeholder branding is retained because no approved Clawd asset was supplied. Favicon/app/Apple touch/OG image files and layout metadata exist; browser/link-preview rendering was not externally verified. |
| Self-hosting and reproducible deployment | Partial | README and setup docs were added/updated, but full installation/deployment was not verified in a working dependency/network environment. |

## 4. Audit findings and decisions

### Findings in the supplied Phase 6 code

1. `app/api/agent/apply/route.ts` accepted change content from the browser. A client could alter the after-content after seeing a diff; the previous SHA check did not bind the server to the exact reviewed patch.
2. There was no persisted proposal record or server-verifiable approval receipt, and no atomic one-shot state to stop two concurrent or replayed commit requests.
3. The agent checked that a branch SHA matched the client's supplied SHA, but a readable public repository was not itself proof that the repo belonged to a GitHub App installation authorized for this account.
4. The test source files existed, but the project did not have a `test` script or supported test runner wired into CI. The prior status text saying tests were absent was imprecise: test files existed; executable runner configuration did not.
5. The settings/key-validation path accepted Anthropic credentials, but the provider registry lacked an Anthropic adapter.
6. GitHub JSON requests did not consistently preserve caller headers / set content type, and `204 No Content` responses were parsed as JSON.
7. Repository tool reads and proposed writes needed stricter size, symlink, secret-file/value, path and branch checks.
8. Some dashboard/activity labels implied readiness or live metrics that were not backed by persisted data.

### Conflicts with previous status notes

- The 8-turn ceiling, source-branch SHA check, and PR source/target validation were indeed already present in the supplied Phase 6 continuation and were retained.
- The status document's remaining approval and persistence items were valid and have now been implemented in code.
- The status document said there was no test runner; inspection found test files but no runnable package script/runner. A supported Node test entry point was added without adding another package dependency.
- The previous notes did not mention the missing Anthropic adapter or the gap between GitHub token readability and App-installation authorization; both were corrected.

### Conservative decisions

- Keep the GitHub App user authorization token flow already in the code. Do not silently redesign it into an installation-token/JWT architecture. Installation membership is verified using endpoints available to a GitHub App user access token. GitHub documentation identifies these endpoints and the Metadata read permission for listing repositories accessible to the user token; the live integration still must be tested against the actual App configuration.
- Do not add shell execution, package installation, repository scripts, or a local untrusted-code sandbox.
- If an approval has been consumed and the upstream GitHub operation fails or becomes ambiguous, do not replay it. Reconcile the GitHub state manually and create a fresh proposal for another attempt.
- Fail closed if installation pagination cannot be completed within the configured bound.

## 5. Changes made

### Approval and proposal security

- Added `supabase/migrations/0004_change_proposals.sql` for persistent per-user proposals, canonical changes, diff hash, expiry, receipt hash, status and resulting GitHub branch/commit/PR metadata. RLS is enabled and direct `anon`/`authenticated` access is revoked; server routes use authenticated user identity plus server-only service-role access.
- Added `lib/agent/proposals.ts` to validate, canonicalize and sort the changes, impose limits (20 files, 100 KB per before/after value, 500 KB aggregate), compute SHA-256 diff hashes, check expiry, and perform atomic status compare-and-set transitions.
- Added `lib/agent/approval.ts` to sign short-lived approval receipts with HMAC-SHA256 using a separate 32-byte `APPROVAL_RECEIPT_SECRET_BASE64`. Claims bind proposal ID, authenticated user ID, repository, source branch, base SHA, canonical diff hash, expiry and a random nonce. The database stores the receipt hash, not the plaintext receipt.
- `app/api/agent/route.ts` persists the server-created proposal. The browser receives the proposal ID and display-only diff. The selected branch must still match its selected SHA before the agent starts.
- Replaced the write contract in `app/api/agent/apply/route.ts`: approve accepts only a proposal ID; commit accepts the proposal ID, short-lived receipt and title; PR accepts proposal ID, title and selected target branch. The commit route reads the actual changes only from the server-side proposal row.
- Approval and consumption transitions include conditional matching of proposal ID, owner, expected status, canonical diff hash and approval token hash. PostgreSQL's conditional update is used as the one-shot compare-and-set, so concurrent/replayed requests cannot both consume the same approved row.
- Before commit, the server revalidates proposal expiry, HMAC claims, receipt hash, current source branch SHA, base tree and exact current file contents. New files must still be absent; modified/deleted paths must be ordinary supported blobs and must match the reviewed `before` content. Symlink/submodule entries are rejected.
- The commit is based on the reviewed base SHA and creates a random `dokter-repo/*` branch. It never updates the source/default branch. The source branch is checked again during preparation and after branch creation; when a movement is detected, the new branch is removed on a best-effort basis.
- PR creation requires a committed proposal, validates a non-Dokter-Repo target branch, checks source branch head against the saved commit SHA, checks the target branch, then claims a one-shot `pr_pending` state before calling GitHub.
- The UI review component no longer submits the change contents as commit input; it calls approve, then commit with the issued receipt.

### Repository access and input hardening

- Added `lib/github/access.ts` and wired it into repository API operations, agent execution, and approval/write operations. It checks the selected repo against `/user/installations` and each `/user/installations/{id}/repositories` listing, including bounded pagination. A readable public repo outside an authorized App installation is denied.
- Added/used conservative repository and branch validators.
- Hardened writable paths against traversal, absolute paths, backslashes, control characters, `.git`, secret-bearing filenames and `.github/workflows/*` paths.
- The agent cannot stage symlink changes, oversized files or likely secret-bearing content; proposal changes are unique by path and no-op diffs are rejected.
- Repository tree and blob reads are bounded; truncated/oversized trees and files are not silently treated as complete context.
- Tightened same-origin checking for authenticated write routes.
- Fixed GitHub request header handling and 204 response parsing. Provider HTTP error bodies are no longer reflected to clients, avoiding accidental credential echoes.

### Provider / agent / UI / developer workflow

- Added a native Anthropic Messages API adapter and registered it, matching the existing accepted Anthropic BYOK path.
- Kept the 8-turn limit and added an 8-total-tool-call ceiling plus a bounded run deadline.
- Added a Node built-in test-runner entry point using the existing TypeScript compiler (no test runner download during test execution), a test aggregator, and CI commands for install, lint, typecheck, tests and build.
- Updated GitHub Actions workflow to run all checks after `npm ci`.
- Updated the dashboard and shell copy so unimplemented activity, health and connection state are not presented as live/connected data. Metadata avoids claiming an already-finalized open-source license; the MIT file remains a candidate pending the PRD release decision.
- Updated README, Supabase/GitHub setup instructions and `.env.example`, including `NEXT_PUBLIC_SITE_URL` and separate server-only encryption/receipt secrets. Removed unused GitHub App ID/private-key/webhook variables from the template because the current OAuth-token integration does not use them.

## 6. Approval and write trust model

The intended sequence is:

1. User selects a repository and branch. The server verifies that the repository belongs to a GitHub App installation visible to that authenticated GitHub user token, then verifies the branch head SHA.
2. Agent tools are read-only except for in-memory proposed changes. It cannot call GitHub write endpoints.
3. The server validates and canonicalizes the proposal and inserts it with the authenticated Supabase user ID, repository, branch, base SHA, diff JSON, hash and 15-minute proposal expiry.
4. The UI displays the diff. A deliberate approval action requests an approval receipt; the server verifies proposal ownership, canonical diff hash, expiry, repository installation access and source branch SHA.
5. Server creates a receipt bound to user/repo/branch/base SHA/diff hash with at most five-minute lifetime, stores its hash and atomically changes `pending` to `approved`.
6. Commit request returns only proposal ID + receipt + commit title. Server verifies signature/claims/database receipt hash, rechecks source branch and exact before-content, and atomically changes `approved` to `consumed` before any GitHub write.
7. Server creates tree/commit from the stored changes and creates a separate random working branch. The base/source branch is never updated.
8. PR request verifies the saved working branch still points at the saved commit and the target branch exists, claims `pr_pending`, then opens the PR.

### Failure semantics

- Expired or stale proposals require a new agent run.
- A consumed approval cannot be replayed. If the GitHub API fails after consumption, or the result is ambiguous after a network failure, manually inspect GitHub and reconcile the state; use a fresh proposal for another attempt.
- If a PR attempt is claimed and GitHub fails/response becomes ambiguous, the proposal stays `pr_pending`; do not retry it automatically, to avoid duplicate PRs. Manual reconciliation is required.
- The service-role key and both server-side master keys remain trusted server secrets. A hostile database/service-role operator remains inside the trust boundary; encryption and HMAC do not make the operator unable to access data.

## 7. Tests and checks

### Added/updated automated test coverage (source present; suite execution blocked)

- Approval receipt claim binding, signature tampering and expiry.
- Canonical diff ordering/hash stability and tamper detection.
- Duplicate, protected, no-op and oversized change rejection.
- Atomic compare-and-set replay/concurrency behavior and matching diff/receipt hashes.
- Branch/repository/path validation.
- GitHub App installation repository membership, including a later pagination page and denial when a repository is not in an installation.
- Anthropic tool-call/result normalization.
- Agent read protections, secret redaction and total 8-call budget.
- Provider error-body suppression to avoid reflecting API credentials returned by an upstream service.
- Existing provider adapter and change-staging tests.

### Executed checks in this environment

| Command / check | Result | Evidence / reason |
|---|---|---|
| `npm ci --no-audit --no-fund` (attempted with retry/timeout limits) | **Failed / timed out** | Registry DNS/network failure (`EAI_AGAIN registry.npmjs.org`); dependency tree remained incomplete. |
| `npm test` | **Failed before test cases ran** | New runner starts, but `server-only` is absent because dependencies are not installed. This is an environment/dependency failure, not a passing test suite. |
| `npm run lint` | **Not runnable** | Exit 127: `eslint: not found`. |
| `npm run typecheck` | **Not runnable** | Exit 2: missing type-definition packages (`estree`, `json-schema`, `json5`, `node`, `react`, `react-dom`) in the incomplete dependency tree. |
| `npm run build` | **Not runnable** | Exit 127: `next: not found`. |
| TypeScript syntax transpilation scan | **Passed (syntax only)** | Global TypeScript compiler scanned 53 `.ts`/`.tsx` source files; 0 syntax diagnostics. This is not a project typecheck. |
| Runtime smoke test | **Passed (narrow scope)** | Exercised HMAC receipt signing/claim binding/tamper/expiry and GitHub installation-membership helper using temporary runtime shims/mocked GitHub fetch. This is not the automated suite or a live GitHub call. |
| Supabase SQL migrations | **Not run** | No configured Supabase project/credentials; migration `0004` has not been applied to a live database. |
| Live GitHub OAuth/App/repository access/commit/PR | **Not run** | No GitHub App/user token or disposable test repository credentials. |
| Live Gemini/OpenAI/Anthropic/DeepSeek API calls | **Not run** | No real provider credentials; adapter protocol correctness is only code/test-source reviewed. |

The test runner now uses the already-declared TypeScript dependency and Node's built-in test facility. Once `npm ci` succeeds, run `npm test`; do not interpret the source tests as executed until a successful TAP report is produced.

## 8. Required environment and deployment notes

- Run all SQL migrations `0001`–`0004` in ascending order.
- Configure Supabase URL/anon key and keep `SUPABASE_SERVICE_ROLE_KEY` server-only.
- Set independent 32-byte Base64 values for `BYOK_ENCRYPTION_KEY_BASE64` and `APPROVAL_RECEIPT_SECRET_BASE64`; do not reuse one key for both purposes.
- Set `NEXT_PUBLIC_SITE_URL`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_APP_SLUG`.
- GitHub App permissions should follow least privilege: Metadata read-only and Contents read-only for repository inspection; Issues read-only and Pull requests read-only for activity cards; Contents read/write and Pull requests read/write only for approved branch commits and PR creation. Install the App only on repositories intended to be available, and approve permission changes on existing installations.
- The current GitHub flow uses a GitHub App user authorization token, not installation-token exchange. GitHub documents that a GitHub App user access token can enumerate visible installations and list repositories for an installation; the repository listing endpoint requires Metadata read permission. This flow must still be verified with the real App configuration and a disposable repo.
- User-facing model IDs and capability eligibility should be checked against the current provider catalog. The present capability regexes are conservative heuristics, not provider-certified capability data.

## 9. Remaining work before production/public challenge claims

1. Install dependencies successfully and run lint, typecheck, `npm test`, and production build; fix any failures revealed by those real checks.
2. Apply and validate migrations in a disposable Supabase project; test sign-up, sign-in, key save/replace/delete, ownership isolation and rate limits.
3. Create/configure the actual GitHub App, verify OAuth callback/cookies and Metadata/Contents/Pull requests permissions, test repo pagination/authorization and all read/write flows against a disposable repository.
4. Add route-level integration tests for proposal creation, cross-user receipt rejection, stale base SHA, commit failures after consumption, PR duplicate protection, and branch movement races.
5. Complete persistent task/conversation history, activity/audit UI, CI workflow/log inspection and repository health reporting if these remain in release scope.
6. Verify responsive and accessibility acceptance on 360–430 px touch devices, reduced motion, focus states and link previews. Do not add Clawd artwork unless an approved licensed/supplied asset is available.
7. Reassess the model capability registry and automatic routing with live provider catalogs, context limits, quotas and actual tool-call tests.

**Final status:** substantial security and integration code has been added, but installation, project checks, database migrations and live integrations remain unverified. This archive is suitable for continued engineering and verification, not a production-ready release claim.


## 10. Targeted fixes — 2026-12-31

This continuation addresses the Agent page issues reported from the deployed guest workspace:

- **Agent responsive layout:** the app's main content column is now a named inline-size container. Agent configuration and Repository activity grids respond to the space left after the desktop sidebar, rather than the browser viewport alone. This prevents desktop breakpoints from forcing too many columns into a narrower content region, including when mobile Chrome requests the desktop site.
- **Historical Gemini model discovery (superseded 2026-12-31):** the prior multi-model implementation parsed model-list `name` values and probed candidate models. The current single-model policy no longer lists the catalogue or probes alternatives; it checks only `gemini-3.5-flash-lite` with `models.get`.
- **Automatic-provider diagnostics:** when configured providers return no model that passes the repository tool-calling check, the error now identifies which provider returned an empty compatible-model list. The Agent settings UI distinguishes saved API keys from confirmed working models and warns when a key has no compatible discovered models.
- **GitHub permission diagnostics:** repository 403 errors now prefer GitHub's `X-Accepted-GitHub-Permissions` header when present. Fallback messages distinguish Contents, Issues, Pull requests, and installation Metadata access instead of labelling every repository 403 as missing Contents access.
- **Repository activity resilience:** pull requests, issues, commits, and counts load independently. A missing permission for one card no longer hides successful results from the other cards; unavailable counts are displayed as unknown rather than incorrectly shown as zero.
- **GitHub setup guide:** documented the minimum read permissions needed for Agent source inspection and activity cards, plus the separate write permissions needed for the approved branch/PR workflow. The guide now calls out that an existing installation must approve permission changes.

### Focused verification

- Added regression tests for Gemini model entries that contain `name` without `baseModelId`, clearer automatic routing diagnostics, the GitHub permission response header, and separate Issues / Pull requests read permissions.
- Ran the focused Gemini, GitHub-client, and router test files: **21 tests passed**. Tests were run using the globally available TypeScript compiler and a temporary `server-only` test stub because the dependency installation did not complete.
- A full `npm ci`, repository-wide lint/typecheck, complete test suite, production build, and live API checks were **not completed**. `npm ci` timed out in this environment; the ZIP excludes its partially populated `node_modules` directory. Live GitHub App permissions and the encrypted Gemini credential are account-side settings and still require a redeployed end-to-end check.


## 11. Explicit Agent file operations — 2026-12-31

The repository Agent's write-tool contract is now explicit instead of asking the model to infer create-versus-overwrite behavior from a generic `write_file` operation:

- `create_file` accepts only a path that does not currently exist.
- `overwrite_file` accepts only an existing text file and replaces its full contents.
- `edit_file` replaces one exact, unique text segment in an existing text file.
- `delete_file` stages removal of an existing text file.
- The system prompt tells the model to inspect repository content first, choose the matching operation, and never claim a write is complete before the server confirms the GitHub commit.
- The review UI now explicitly says these are file operations awaiting approval and clarifies that approval covers create, edit, overwrite and delete.
- `SETUP_GITHUB.md`, `README.md`, and the PRD write-tool section now document the same operations and permission requirement.

All operations still pass through the existing server-side canonical diff, approval receipt, base-branch/file revalidation, one-time approval consumption, and isolated `dokter-repo/*` branch commit flow. The default/source branch is never written directly. Secret-bearing paths, `.github/workflows`, symlinks, binaries, and oversized files remain protected. GitHub App **Contents: Read and write** permission must be enabled and approved on the existing installation for accepted proposals to be committed.

### Verification for this slice

- TypeScript syntax transpilation passed for the four changed TS/TSX source/test files (0 syntax diagnostics).
- Added focused test cases for create-only-on-new-path, overwrite-only-on-existing-path, partial edit, delete, and staged diff state.
- Full test execution, lint, project typecheck, and production build were not completed because `npm ci` timed out and left dependencies incomplete. No live GitHub write was attempted.


## 12. Agent layout, Gemini resilience, and Repository Pulse — 2026-12-31

This update records the targeted changes applied to the uploaded `dokter-repo-final.zip` source.

### Agent layout

- The application frame now explicitly occupies the available width, clips horizontal overflow, and uses border-box sizing.
- The desktop sidebar has an explicit flex basis in both expanded and rail modes. The main content uses a zero-basis flexible column with `min-width: 0`, preventing intrinsic child width from forcing an oversized flex row.
- A stable scrollbar gutter prevents the main column from changing width when vertical overflow appears/disappears.
- Existing `app-main` container queries are retained. Agent grids continue to respond to the actual content column, not just the browser viewport. The change does not claim a browser-based viewport sweep; desktop-site behavior still needs a real browser check.

### Gemini discovery and request resilience

- Gemini discovery now excludes non-`gemini-` model families before function-calling probes. In particular, `gemma-4-26b-a4b-it` is not offered as a Gemini repository-tools model by this adapter; its presence in a deployed UI is evidence that the deployment may be running a different/older source snapshot or catalog path.
- Gemini discovery is bounded to the first eight eligible catalog candidates and probes at concurrency two instead of probing the full catalogue in batches of four. Only models that complete the existing function-call and continuation probe are cached and returned.
- Concurrent discovery requests for the same provider/key share one in-flight promise. Cache keys remain SHA-256 digests; raw API keys are not stored as cache keys.
- Provider HTTP requests now retry a bounded number of times for 408, 429, 500, 502, 503 and 504 responses, with exponential backoff and jitter. A valid `Retry-After` is honored when it fits the bounded wait budget; longer retry windows are surfaced rather than retried prematurely. Each attempt retains a 40-second timeout. Retries do not remove the upstream outage or guarantee success.
- Existing automatic routing continues only after retryable discovery/execution failures and checks each configured provider's discovered tool-compatible models. Manual selection remains pinned to the selected provider/model and does not silently fall back.
- Agent UI now explains active discovery, empty compatible catalogues, and discovery errors, and retains the existing refresh action.

### GitHub Repository Pulse

- GitHub HTTP 422 errors now identify the request method and endpoint path without including authorization headers or tokens.
- Each Repository Pulse endpoint (pull requests, issues, commits, pull-request count and issue count) is handled independently. An endpoint failure adds a diagnostic warning and does not discard successful endpoint data.
- Unknown counts remain `null` rather than being presented as zero. The UI includes a per-panel refresh action and preserves successful cards when another endpoint fails.

### Regression coverage added or extended

- Layout flex sizing, stable scrollbar gutter and container-query contract.
- Gemini Gemma-family exclusion.
- Provider transient 503 retry and bounded persistent 429/503 retries.
- GitHub 422 endpoint diagnostics and secret non-disclosure.
- Existing router tests cover retryable automatic fallback and explicit/manual model resolution without silent provider substitution.
- Repaired `tests/runner.test.cjs`: the uploaded archive contained Gemini TypeScript test code in the `.cjs` runner entrypoint, so the declared `npm test` command could not execute the intended suite. It is now a CommonJS aggregator that loads the test modules.

### Verification state for this update

- `npm ci` was attempted twice and did not complete; the offline retry confirms the required `zod` tarball is not in the local npm cache. The project dependency tree is therefore unavailable.
- Full `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` cannot honestly be reported as passed in this environment until dependencies install successfully.
- Focused tests executed with the globally available TypeScript compiler and a temporary `server-only` stub: **29 passed, 0 failed** across Gemini, routing, provider HTTP, GitHub client and layout contract tests.
- A source transpilation scan passed for **71 `.ts` / `.tsx` files with 0 syntax diagnostics**. This is syntax verification, not a semantic project typecheck.
- The full test aggregator was attempted but stops at the missing `zod` package because `npm ci` could not complete. The standard `npm test` command is therefore not verified end-to-end.
- No live Gemini, GitHub, Supabase, or Vercel credentials were used. Live provider outage behavior, actual GitHub 422 source, viewport rendering and deployed-source parity remain external verification items.

## 13. Phase 2 — Gemini Free Tier, Agent routing, and GitHub Repository Pulse — 2026-12-31

This phase supersedes the Gemini-discovery and Repository Pulse implementation details in Section 12. The Agent page layout was already fixed in the uploaded source and was not redesigned in this phase; the only Agent page changes are model-status copy and the targeted refresh request.

### Gemini model registry and quota behavior

- Superseded on 2026-12-31 by the single-model Gemini policy below: only `gemini-3.5-flash-lite` is exposed for Gemini Agent use. Earlier multi-model candidates are no longer selectable or eligible for automatic fallback.
- Discovery performs one `GET /v1beta/models/gemini-3.5-flash-lite` and checks `generateContent` support for that exact model. It no longer calls `models.list`, retrieves the broad Gemini catalogue, or probes alternatives. The result is deduplicated in-process and cached for 30 minutes; the model GET itself is cached for 10 minutes. A Vercel cold start may repeat one non-generative model GET, not generation probes. Refresh invalidates only this model/key check and the corresponding discovery cache.
- Function-calling support in the registry is marked as documented rather than claiming a live probe for every key. The explicit provider diagnostic can execute a real function-call / function-response round trip. During Agent execution, the Gemini adapter validates returned function-call structure, names/IDs, tool responses, finish reasons, and required thought signatures (for models that require them) before tool results are accepted. Compatibility success observed during a real round trip is cached in-process.
- HTTP handling parses Google `QuotaFailure` and `RetryInfo` details, metric/ID/dimensions/limit values, `Retry-After`, and request IDs. It distinguishes RPM, input TPM, daily quota, explicit zero quota, and unknown scope. Multiple quota violations are classified by their strongest applicable limit. Temporary 408/5xx and known temporary RPM/TPM failures get at most two retries with bounded exponential jitter; permanent/zero/daily and unclassified 429 responses are not retried against the same quota. Long retry windows are surfaced rather than retried early.
- Superseded on 2026-12-31: Gemini has no in-provider model fallback. Automatic routing may try another configured AI provider only when its API key is saved; manual selection never switches models/providers.
- Confirmed zero/daily quota blocks are recorded against the existing `rate_limits` table for 24 hours using a one-way digest of the API key. No raw API key is stored and no schema migration is added. This circuit breaker avoids retrying known-exhausted project/model quotas across Vercel cold starts. If Google does not report a scope, the cache conservatively suppresses the project rather than repeatedly trying other models.
- The reported `generate_content_free_tier_input_token_count` with a limit of `0` is now classified as a zero-quota condition and is not retried. Its quota dimension/model ID determines whether the block applies to one model or the project. Dokter Repo never enables billing.

### GitHub Repository Pulse

- The two Search API requests for issue/PR counts have been removed. Pulse now reads open Pull Requests, open issue/PR records, and recent commits from three repository-scoped REST endpoints in parallel. Issues returned by GitHub are filtered to exclude PR records.
- Each endpoint result is independent. A 403 on Issues does not erase successful Pull Requests or commits; a failure does not become an empty list or a zero count. The `Link` header is used to determine whether the first page is complete. If more pages exist, the exact count is `null`/unavailable; the implementation does not fetch every issue/PR merely to construct a count. At most 100 items are read per list endpoint and five commits are requested.
- GitHub errors now retain safe `message`, structured `errors` (`resource`, `field`, `code`, `message`), allowlisted documentation URL, method/endpoint, HTTP status, and request ID. Authorization/token headers and credential patterns are redacted. The `X-Accepted-GitHub-Permissions` header is used when provided; otherwise `/issues` and `/search/issues` 403s explain the separate **Issues: Read-only** permission requirement.
- The historical HTTP 422 report did not include GitHub's response `errors` array or request ID in the supplied report, so the precise rejected field cannot be proven retrospectively. The identified design defect was reliance on `/search/issues` with repository qualifiers for count cards. Repository-scoped list endpoints remove this Search API dependency. `SETUP_GITHUB.md` documents that the target repository must be accessible to the authenticated installation and explains that a repository-scoped endpoint 422 still requires its detailed response/request ID for narrower diagnosis.
- The source code cannot grant the GitHub App Issues permission. An App owner must set Repository permissions → Issues → Read-only, save, then approve the updated permission on the existing installation and confirm the target repository is selected. The exact steps are in `SETUP_GITHUB.md`.

### Files modified in this phase

- Agent/API: `app/agent/page.tsx`, `app/api/agent/route.ts`, `app/api/ai/route.ts`.
- GitHub API/UI: `app/api/github/route.ts`, `components/agent-workspace-panels.tsx`, `lib/github/client.ts`, `lib/github/repository-activity.ts`.
- Gemini/provider routing: `lib/ai/providers/gemini.ts`, `lib/ai/providers/http.ts`, `lib/ai/providers/registry.ts`, `lib/ai/router.ts`.
- Tests: `tests/gemini.test.ts`, `tests/provider-error.test.ts`, `tests/router.test.ts`, `tests/github-client.test.ts`, `tests/repository-activity.test.ts`.
- Documentation: `README.md`, `SETUP_GITHUB.md`, `IMPLEMENTATION_STATUS.md`.

No migration, environment-variable rename, paid billing dependency, or Agent layout/CSS change was introduced in this phase. Existing Supabase ownership, encrypted BYOK, GitHub installation access, approval receipts, atomic consumption, branch/SHA validation, protected paths, and proposal-only GitHub writes remain in place.

### Verification results in this environment

- Focused automated tests: **51 passed, 0 failed** across Gemini discovery/manual validation/function-call diagnostics, provider quota/retry classification, router fallback, GitHub 403/422 parsing, credential redaction, and Repository Pulse partial-data/count behavior. These ran with Node.js 22.16.0, the globally installed TypeScript compiler, and a temporary `server-only` test shim because the project dependency installation did not complete.
- TypeScript syntax transpilation: **69 `.ts` / `.tsx` files, 0 syntax diagnostics** using the globally installed TypeScript compiler. This confirms syntax only; it is not a substitute for `npm run typecheck`.
- `npm ci --no-audit --no-fund`: **did not complete**; installation timed out, leaving dependencies unavailable. The partially created `node_modules` directory is not included in the deliverable archive.
- `npm run lint`: **not run to completion** — `eslint: not found` because dependencies are missing.
- `npm run typecheck`: **not clean / blocked** — TypeScript started, but the dependency tree and declarations (`react`, `next`, `lucide-react`, `@supabase/*`, `zod`, Node types, etc.) are missing; the resulting cascade cannot be treated as a valid project typecheck.
- `npm test`: **blocked** — the test runner stops before the suite because `zod` is not installed.
- `npm run build`: **blocked** — `next: not found` because dependencies are missing.
- Live Google API, GitHub App installation permission, Supabase, and Vercel deployment checks were not performed; no user credentials were available. Official Google documentation and API model-catalog behavior were reviewed, but Free Tier quota and function-calling round-trip success have not been live-verified for the user's API key.

**Release status:** the targeted implementation and focused mocked regression suite are complete. A clean dependency installation and the four standard project commands, followed by live Google/GitHub/Supabase checks, are still required before claiming a clean build or production readiness.


### Gemini single-model policy update — 2026-12-31

- Gemini Agent model selection is now restricted to exactly `gemini-3.5-flash-lite` (`GEMINI_PRIMARY_MODEL`). Other Gemini IDs, including Pro, Flash, preview, and older Flash-Lite variants, are not exposed as choices or automatic fallbacks.
- Gemini discovery uses `GET /v1beta/models/gemini-3.5-flash-lite` and checks `generateContent` support for that exact model. It no longer calls `models.list`, retrieves the broad Gemini catalogue, or probes alternative models. Discovery does not issue generation requests.
- Automatic routing can move from Gemini to another provider only if that provider has a saved key. There is no fallback to another Gemini model. Explicit/manual Gemini selection remains pinned and does not silently switch providers or models.
- OpenAI, Anthropic, and DeepSeek registry, model discovery, and selection logic remain unchanged.
- Documentation basis: [Google model page](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) documents the stable ID, Free Tier standard input/output, and function calling. Google Free Tier eligibility and actual quota remain project-specific; this change does not establish the user's project quota or perform a live authenticated generation test.
- The previous multi-model Gemini Free Tier allowlist described earlier in this file is superseded by this single-model policy.


### Gemini single-model follow-up verification — 2026-12-31

- The API-key save/authentication check in `lib/ai/providers/validate.ts` now calls `GET /v1beta/models/gemini-3.5-flash-lite` directly; it no longer requests `/models?pageSize=1`. Settings validation, model discovery, and manual selection therefore address the same sole Gemini model.
- The focused Gemini, provider-router, provider-diagnostics, and quota/retry tests were rerun after this follow-up: **37 passed, 0 failed**. The diagnostics test also asserts that no Gemini model-catalogue URL is requested.
- A syntax-only transpilation scan passed for **69 TypeScript/TSX files with 0 diagnostics**. Full lint, semantic typecheck, full test aggregator, and Next.js build remain unverified because the dependency installation did not complete (`zod`, Next.js, ESLint, and project declarations are unavailable in this environment).
- No OpenAI, Anthropic, or DeepSeek model registry/default behavior was changed.
