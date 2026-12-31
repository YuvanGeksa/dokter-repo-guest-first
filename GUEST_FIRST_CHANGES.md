# Guest-first update — deployment notes

## What changed

- No email/password login or registration form. `/login` redirects to `/dashboard` for old bookmarks.
- A Supabase Anonymous Auth user is provisioned automatically, so server-side user ownership and `user_id` rows still work.
- Connect GitHub to authorize repositories and bind the workspace to the verified numeric GitHub account ID.
- On a different browser/device, connecting the same GitHub account transfers saved provider credentials, GitHub connection data, and proposal history to the new guest ID. Pending or approved proposals are invalidated because their approval receipts are tied to the previous user ID.
- The shared app shell now has an iOS-inspired Dark Liquid Glass treatment and a safe-area-aware mobile tab bar.

## Required steps after deployment

1. In Supabase, enable **Authentication → Allow anonymous sign-ins**.
2. In the Supabase SQL Editor, run `supabase/migrations/0005_github_workspace_restore.sql` after migrations `0001`–`0004`. If the database is new, run all migrations in ascending order.
3. Keep the existing Vercel environment variables. No new secrets were added.
4. Redeploy the project.
5. Open `/dashboard`, confirm the guest workspace loads, then open Repositories and connect GitHub.
6. To test recovery, use a separate browser profile/device, connect the same GitHub account, and confirm BYOK credential status and prior proposal records are restored.

## Important limits

- The restored identity is workspace data, not the original Supabase session. GitHub must be reconnected on each new browser/device.
- Disconnecting GitHub removes the recovery link.
- The current code does not yet collect a CAPTCHA token for anonymous sign-in. Add CAPTCHA/Turnstile support and stale anonymous-user cleanup before public production exposure.
- Live Supabase migration execution, GitHub OAuth, workspace recovery, typecheck, lint, test suite, and production build were not verified in this environment. The TypeScript/TSX syntax transpilation check passed for 53 files.


## Gemini model selection follow-up — 2026-12-31

- Dokter Repo's Gemini integration now exposes only `gemini-3.5-flash-lite`; no Pro, alternate Flash, preview, or other Gemini IDs are selectable or used as an automatic Gemini fallback.
- API-key validation and model discovery use `models.get` for that exact model instead of requesting the Gemini model catalogue.
- Automatic routing may use another already-configured AI provider when Gemini is unavailable; non-Gemini provider model selection is unchanged.
- Focused regression checks passed (37/37); full lint/typecheck/test/build remain blocked by missing dependencies in the working environment.
