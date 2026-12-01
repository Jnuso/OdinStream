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

## Supabase Auth configuration

After the frontend has a stable HTTPS URL, set it as the Supabase **Site URL** and
add only the exact production and approved preview URLs under **Redirect URLs**.
Then verify the email flows in
[email-delivery.md](./email-delivery.md).

## Verification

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

## Security rollout checks

Set FORWARDED_ALLOW_IPS only to verified ingress proxy addresses or networks that overwrite forwarding headers. Where the platform cannot provide that assurance, enforce client limits at the trusted edge. Confirm independent clients receive independent limits. Configure verify-full and the trusted CA for the actual database pooler hostname. Checking TLS from inside the deployment avoids assuming a workstation and the deployed service use the same trust store.

Email confirmation and recovery links use PKCE. Open the email link in the browser that requested it. If another device is needed, start a fresh request there. During emergency signing-key retirement, confirm the issuer publishes the updated public key set and restart all API processes to discard cached keys.

For accounts created before profile setup, ask members with email-derived public identifiers to choose replacements. Check affected counts privately and preserve deliberately chosen names.
