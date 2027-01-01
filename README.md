# Dokter Repo — Your AI Repository Engineer

Dokter Repo is a self-hostable, GitHub-native AI repository assistant. It uses Next.js App Router, React, Supabase Auth/Postgres, GitHub APIs, and provider adapters with BYOK credentials.

## Local development

1. Use Node.js 22 and npm.
2. Copy `.env.example` to `.env.local` and configure Supabase, the server encryption key, approval receipt secret, and GitHub App authorization credentials.
3. Enable **Allow anonymous sign-ins** in Supabase Authentication. Dokter Repo uses a guest-first workspace and does not show email/password login.
4. Run every migration in `supabase/migrations/` in ascending order (`0001` through `0006`) in the Supabase SQL Editor.
5. Install and verify:

   ```bash
   npm ci
   npm run dev
   ```

6. Run checks before opening a PR:

   ```bash
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```

See `SETUP_AUTH.md` and `SETUP_GITHUB.md` for service configuration. Never expose server secrets through `NEXT_PUBLIC_*` variables.

## Guest workspaces and GitHub

Visitors receive a Supabase Anonymous Auth user automatically. The resulting verified `user.id` scopes provider credentials, GitHub connection tokens, rate limits, and change proposals without asking for email or password. Connect GitHub in Repositories to grant repository access. The GitHub connection also stores the verified numeric GitHub account ID as a workspace recovery key. On a new browser/device, reconnecting the same GitHub account moves that account's saved BYOK settings and workspace records to the new guest ID. It does not restore the old Supabase session itself; users reconnect GitHub on each new device. Disconnecting GitHub removes the recovery link. See `SETUP_AUTH.md` for details. CAPTCHA token support and scheduled stale-guest cleanup are still required before a public production launch.

## Repository access and write safety

The server does not treat public visibility or a readable branch as proof of authorization. Repository actions first verify membership in a GitHub App installation visible to the authenticated GitHub user token.

The Agent can inspect repository files and propose four explicit file operations: create a new file, overwrite a whole existing file, edit a unique text section, or delete a file. Agent-generated changes are persisted in `change_proposals` with the authenticated user, repository, source branch, base commit SHA, canonical diff, and a short expiry. The browser sends only a proposal ID for approval. The server returns a short-lived HMAC receipt bound to those values, and the commit endpoint verifies the receipt and canonical diff before an atomic `approved` → `consumed` transition. Only the server-stored changes are applied. The source branch head and file contents are rechecked, and writes create a new `dokter-repo/*` branch. Replayed or concurrent approval requests cannot consume the same proposal twice.

The receipt key (`APPROVAL_RECEIPT_SECRET_BASE64`) must be a separate 32-byte secret. The included Node test runner uses the project TypeScript compiler and does not download a runner at test time. A GitHub write failure after a proposal is consumed, or after a pull-request attempt is claimed, must be reconciled manually or retried with a fresh proposal; approvals are never replayed.

## Current product scope

The repository is an implementation continuation, not a claim that every item in `PRD.md` is complete. `IMPLEMENTATION_STATUS.md` contains the current requirement-to-code mapping, executed checks, and unverified integrations. In particular, live GitHub/Supabase/provider behavior, comprehensive activity history, CI/workflow inspection, repository health scanning, advanced refraction/haptics, and permanent GitHub identity restoration remain incomplete or unverified.

## Gemini Free Tier and Repository Pulse

Gemini Agent execution is pinned to exactly one model: `gemini-3.5-flash-lite`. Dokter Repo checks only this model with Google's `models.get` endpoint; it does not retrieve a broad Gemini catalogue, probe alternative Gemini models, or issue synthetic generation requests during discovery. The official model page documents it as stable, Free Tier for standard input/output, and function-calling capable; however, Free Tier eligibility and remaining quota are still project-specific and are not assumed. See [Google model details](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) and [Google AI Studio rate limits](https://aistudio.google.com/rate-limit). A manual Gemini selection stays deterministic. In automatic routing, if Gemini 3.5 Flash-Lite is unavailable, quota-blocked, or temporarily failing, Dokter Repo may continue to another AI provider only when that provider's API key is already configured. It never switches to another Gemini model, turns on billing, or silently changes an explicitly selected model. OpenAI, Anthropic Claude, and DeepSeek model discovery and selection remain provider-specific and unchanged.

Repository Pulse reads pull requests, issues, and commits from independent repository-scoped GitHub endpoints. A missing Issues permission is an external GitHub App setting, not something application code can grant. Counts are shown only when the returned page is complete; see `SETUP_GITHUB.md` for the permission approval steps and pagination behavior.
