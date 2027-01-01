# OdinStream deployment runbook

## Services

Use the [Render development frontend](https://odinstreamtest.onrender.com/) to
review changes pushed to `develop`. The frontend uses the [Render development
API](https://odinstream-api-test.onrender.com/health) at
`https://odinstream-api-test.onrender.com`.

[render.yaml](../../render.yaml) defines the FastAPI service. The frontend is
built and deployed separately as a static Vite site on Render.

## Render API service

Create or verify the service from the repository blueprint:

- Service name: `odin-stream-api`
- Root directory: `backend`
- Build command: `pip install -r requirements.txt`
- Start command: `uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --no-access-log`
- Health check: `/health`
- Runtime: Python 3.12

Enter these values directly in the Render dashboard as secrets or environment
variables; never commit them:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY`
- `DATABASE_URL` using the Supabase session pooler and the least-privilege
  `odin_api_login`
- `TMDB_READ_ACCESS_TOKEN`

Set `CORS_ORIGINS` to `https://odinstreamtest.onrender.com` for the development
API. Use exact HTTPS origins without trailing slashes, separated by commas if
more than one frontend is approved.

## Frontend service

Build from `frontend` with:

```sh
npm ci
npm run build
```

Publish `frontend/dist` and set these build-time variables in the hosting
dashboard:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_API_BASE_URL` to `https://odinstream-api-test.onrender.com` for development

Only the publishable Supabase key belongs in frontend configuration. Never expose
the database URL, secret key, service-role key, or TMDB token.

## Optional error tracking

Set `SENTRY_DSN` on the API and `VITE_SENTRY_DSN` at frontend build time to enable Sentry. Set `SENTRY_ENVIRONMENT` and `VITE_SENTRY_ENVIRONMENT` to `development` for the Render test deployment. The API adds the Render commit as its release. The frontend can also use `VITE_SENTRY_RELEASE` to identify a build. Leave the DSNs unset for local development unless you are testing reporting.

Unexpected API exceptions, browser crashes, and browser requests that fail to reach the API or receive HTTP 5xx can generate error events. Reports retain an error category and application stack locations. The integration omits account identifiers, request data, breadcrumbs, and raw exception messages. Tracing and session replay are disabled. [Sentry JavaScript options](https://docs.sentry.io/platforms/javascript/guides/react/configuration/options/) · [Sentry Python data collection](https://docs.sentry.io/platforms/python/data-management/data-collected/)

## Supabase Auth configuration

After the frontend has a stable HTTPS URL, set it as the Supabase **Site URL** and
add only the exact production and approved preview URLs under **Redirect URLs**.
Then verify the email flows in
[email-delivery.md](./email-delivery.md).

## Verification

Check that the develop database workflow has applied the migrations through
`20261201140000_profile_safety.sql` before verifying block and mute. The API's
feed can continue to serve posts while the API and database roll out separately.

Run the standard checks before deployment:

```sh
cd frontend && npm test && npm run build && npm run lint
cd ../backend && python -m unittest discover -s tests -v
```

After deployment, run the standard-library smoke test without printing secrets:

```sh
BASE_URL=https://odinstream-api-test.onrender.com \
EXPECTED_ORIGIN=https://odinstreamtest.onrender.com \
CHECK_READY=1 \
CHECK_SECURITY_HEADERS=1 \
python3 tests/test_deploy_smoke.py
```

Confirm `/health`, `/ready`, CORS, security headers, public catalog access, and
authenticated access with a disposable account. Record only URLs, timestamps,
and pass/fail results in the handoff.

For develop pushes that change `backend/` or `render.yaml`, the **Develop post-deploy smoke** workflow waits until the API returns the pushed `X-OdinStream-Revision` value. The workflow checks the frontend HTML, JavaScript bundle, linked install manifest, both PNG icons, the walkthrough page and a byte range from the MP4. It also checks API health and readiness, public movie and TV searches and title details with watch options, anonymous library access denial, and whether the frontend origin can send a library save with the `Authorization` and `Content-Type` headers. Deploy the frontend containing the install assets before running the smoke check against this change.

GitHub requires the post-deploy workflow to be present on the default branch for automatic runs. Render’s API service must deploy from `develop` for those paths. Backend tests and the migration workflow can finish before Render deploys because the post-deploy run is separate from the push checks. [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) · [Render deploys](https://render.com/docs/deploys)

For a manual API deploy, run **Develop post-deploy smoke** from the `develop` branch and enter its full commit SHA. The workflow requires all four `SMOKE_*` values below as GitHub Actions secrets. If any are missing, the public checks still run and the workflow reports a configuration failure.

On December 2, 2026, the public smoke check passed against API revision
`d054bb0`. In Chromium, keyboard search and title navigation opened
*Inception* at desktop width and *Breaking Bad* with an iPhone-sized viewport.
Both title headings received keyboard focus. The pages displayed U.S. watch
options and JustWatch attribution without horizontal overflow. The mobile title-share URL also opened *Breaking Bad*
and kept the shared profile destination when a guest selected **View shared
profile**. [Visitor acceptance card](https://trello.com/c/S4RTAes7)

The [earlier manual run](https://github.com/Jnuso/OdinStream/actions/runs/46960809669) lacked disposable-account configuration. The [development check on 7078a10](https://github.com/Jnuso/OdinStream/actions/runs/53031040582) passed the public and signed-in checks. It verified the tour and video seeking, exercised the watchlist, logged and undid a rewatch, checked that the original score and note survived, and confirmed the movie count returned to its starting value. The job removed its temporary entries and signed out of the test session. Hosted email confirmation and recovery have a separate [verification guide](email-delivery.md).

For frontend changes, open the [tour](https://odinstreamtest.onrender.com/tour.html) in a fresh browser context. Seek to Statistics and use **Try the demo**. Confirm that *Signal North* opens, **Demo → Reset sample data** restores the initial state and the standalone video loads without a backend request. The [walkthrough](demo-script.md) has the remaining steps.

Test the [demo link](https://odinstreamtest.onrender.com/?demo=1#/home) with JavaScript disabled. **Watch the 74-second tour** should open the video and transcript immediately. With scripting enabled and the main JavaScript file blocked, the link should appear after four seconds. Restore scripts and reload to check that the tracker replaces the fallback.

For the signed-in viewer smoke test, set `SMOKE_SUPABASE_URL`,
`SMOKE_SUPABASE_PUBLISHABLE_KEY`, `SMOKE_TEST_EMAIL`, and `SMOKE_TEST_PASSWORD`
in the local environment or CI secret store. Use a verified disposable account
with profile setup complete. Reserve it for this check. Leave at least one of *Inception* and *The Matrix* free of saved titles, watches, favorites and reviews.

The check skips movies with existing collection activity. It saves a temporary watchlist title, logs a movie, adds an 8.3 rating and a test note, then logs and undoes a repeat. It checks the surviving rating, note, play count and Statistics. It undoes the first watch, verifies that the original movie count and temporary watchlist entry returned, removes that entry and ends only its own session. Cleanup uses IDs created by this run.

After a network interruption, check the disposable account before retrying. If both titles already have activity, the check stops before creating a watch. Preserve unrelated entries.

Run the following command after the development deploy succeeds.

```sh
python3 tests/test_deploy_smoke.py --base-url https://odinstream-api-test.onrender.com --viewer-only --timeout 90
```

## Security rollout checks

Set FORWARDED_ALLOW_IPS only to verified ingress proxy addresses or networks that overwrite forwarding headers. Where the platform cannot provide that assurance, enforce client limits at the trusted edge. Confirm independent clients receive independent limits. Configure verify-full and the trusted CA for the actual database pooler hostname. Checking TLS from inside the deployment avoids assuming a workstation and the deployed service use the same trust store.

Email confirmation and recovery links use PKCE. Open the email link in the browser that requested it. If another device is needed, start a fresh request there. During emergency signing-key retirement, confirm the issuer publishes the updated public key set and restart all API processes to discard cached keys.

For accounts created before profile setup, ask members with email-derived public identifiers to choose replacements. Check affected counts privately and preserve deliberately chosen names.
