# Setup Supabase guest sessions

Dokter Repo no longer asks visitors to create an email/password account. It creates a Supabase Anonymous Auth user automatically and uses that verified `user.id` for BYOK credentials, GitHub connections, rate limits, and change proposals.

1. Open your Supabase project → Authentication → Sign In / Providers (or the Auth configuration page) and enable **Allow anonymous sign-ins**.
2. Run every SQL migration in `supabase/migrations/` in ascending order (`0001` through `0005`).
3. Add the environment variables from `.env.example` to the server deployment. Generate independent secrets:
   - `BYOK_ENCRYPTION_KEY_BASE64`: `openssl rand -base64 32`
   - `APPROVAL_RECEIPT_SECRET_BASE64`: `openssl rand -base64 32`
4. Set `NEXT_PUBLIC_SITE_URL` to the deployed origin. The application does not use Supabase email/password callbacks.
5. Keep `SUPABASE_SERVICE_ROLE_KEY`, both secret values, and GitHub OAuth credentials server-side. Never prefix them with `NEXT_PUBLIC_`.
6. Deploy and open `/dashboard`. A guest session should be created automatically. Then test **Connect GitHub** from Repositories.

## Guest workspace behavior

- A guest is still a real Supabase Auth user with a server-verifiable UUID and the `authenticated` Postgres role. Existing user-owned tables and ownership checks continue to work.
- No email, password, or separate Dokter Repo login form is shown.
- Guest workspaces are temporary Supabase identities. If browser data is cleared or the user changes devices, a new guest is created. Reconnecting the same GitHub account restores the previous workspace data by moving it to the new guest ID.
- The GitHub numeric account ID is stored as the workspace recovery key; the encrypted GitHub access token remains server-side. Disconnecting GitHub removes this recovery link.
- This is workspace restoration, not a permanent Supabase Auth login session. A user must reconnect GitHub from each new browser/device.
- Supabase recommends CAPTCHA / Cloudflare Turnstile to reduce automated anonymous-user creation. This code does not yet render a CAPTCHA or pass a `captchaToken` to `signInAnonymously()`, so do not enable a CAPTCHA challenge until that token flow is implemented. Treat the current guest flow as limited beta until CAPTCHA support and an old-anonymous-user cleanup policy are in place.

Losing the BYOK encryption key makes existing encrypted credentials unreadable. Back up the key securely and separately from the database. Rotating `APPROVAL_RECEIPT_SECRET_BASE64` invalidates any approval receipts that have not yet been consumed.
