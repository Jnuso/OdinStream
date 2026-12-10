# Google sign-in

OdinStream offers **Continue with Google** through Supabase Auth. Google verifies the email address, so Google sign-ups receive no confirmation email and do not count against the Supabase email rate limit. Email and password sign-in is unchanged.

The button is shown by default. Set `VITE_GOOGLE_SIGN_IN=false` for a frontend build whose Supabase project does not have the Google provider enabled (for example a local stack without Google credentials); otherwise the button reports that the provider is not enabled.

## How it works

- The frontend calls `supabase.auth.signInWithOAuth({ provider: "google" })` ([googleAuth.ts](../../frontend/src/data/googleAuth.ts)). The browser goes to Google, then to Supabase, then back to the site root with a PKCE code that the existing auth client exchanges for a session.
- Google users receive ordinary Supabase access tokens, so the backend verifies them exactly as before. No API or database changes are needed for sign-in.
- **Account deletion.** Google-only accounts have no password to confirm. They type `DELETE`, and the backend deletes the account only if the session completed a Google sign-in within the last 10 minutes. The time comes from the signed token's `amr` claim, so it cannot be forged by the browser. Otherwise the API returns `401 reauthentication_required`, and the page offers **Sign in with Google again**. Accounts that also have a password (`email` provider), or whose providers cannot be read, must still confirm their password. See [account_deletion.py](../../backend/app/account_deletion.py).

## Setup (hosted)

Requires Google Cloud access and Supabase dashboard access for the project. Keep the client secret out of Git and chat.

1. **Google Cloud Console → APIs & Services → OAuth consent screen.** Choose *External*, add the app name, support email, and the `email`, `profile`, and `openid` scopes. While the app is in *Testing*, add each tester's Google account under *Test users*.
2. **Credentials → Create credentials → OAuth client ID → Web application.**
   - Authorized JavaScript origins: `https://odinstreamtest.onrender.com`
   - Authorized redirect URI: `https://<project-ref>.supabase.co/auth/v1/callback` (the project's Supabase URL plus `/auth/v1/callback`)
3. **Supabase → Authentication → Sign In / Providers → Google.** Enable it and paste the client ID and secret.
4. **Supabase → Authentication → URL Configuration.** Confirm `https://odinstreamtest.onrender.com` (and `/`) is an allowed redirect URL.
5. No Render change is needed: the button is on by default. To hide it temporarily, add `VITE_GOOGLE_SIGN_IN=false` to the frontend static site's environment in Render and redeploy.

## Setup (local)

1. Create a second OAuth client (or add to the first) with origin `http://localhost:5173` and redirect URI `http://127.0.0.1:54321/auth/v1/callback`.
2. Export `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`, set `enabled = true` under `[auth.external.google]` in `supabase/config.toml` (do not commit it), and restart Supabase.
3. Restart Vite. If you run local Supabase without Google credentials, add `VITE_GOOGLE_SIGN_IN=false` to `frontend/.env.local` instead so the button is hidden.

## Verify

- [ ] Continue with Google appears on Sign in and Create account, not on Reset password.
- [ ] A new Google account completes onboarding and receives no confirmation email.
- [ ] Signing out and back in with Google returns to the same profile and library.
- [ ] Deleting a Google-only account within 10 minutes of signing in succeeds; after 10 minutes the page asks to sign in again.
- [ ] A password account still asks for its password when deleting.

Tests: [frontend](../../frontend/tests/google-sign-in.test.tsx) · [backend](../../backend/tests/test_account_deletion.py)
