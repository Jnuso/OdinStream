# Local OdinStream tests

From the repository root, create and activate a Python virtual environment.
Install the backend dependencies and the frontend packages, then install the
Playwright Chromium build once.

```sh
python -m pip install -r backend/requirements-test.txt
npm --prefix frontend ci
npm --prefix frontend exec -- playwright install chromium
python tests/run_local.py
```

The runner checks the backend, deployment smoke logic, frontend, and production
build. It also launches the frontend in desktop and mobile Chromium, using fixed
API and Auth responses for visitor search, title and episode navigation, partial
search recovery, sharing, sign-in, and watchlist persistence across reload. The
browser tests use emulated mobile Chromium and do not open a native Messages
app. The browser suite also checks stale episode responses, missing titles, and
watchlist retries after temporary save failures. These suites require no hosted
account, database credentials, or TMDB token. To use an existing Chromium
binary, set `ODIN_CHROMIUM_PATH` to its absolute path.

Run just the browser suite with `npm --prefix frontend run test:e2e`. Run the
database policy suite separately with Docker and the pinned Supabase CLI.
[Local Supabase setup](../supabase/README.md)

## CI change detection

Frontend and backend workflows always publish their existing checks, but skip dependency installation, tests, builds, audits, Playwright browser checks, and Python lint when the complete diff contains only `documentation/**` or the explicitly listed README/agent guidance files in `ci_changes.py`. A small standard-library regression suite and the diff check still run. Database, integration, and API deployment-candidate workflows retain their path filters and exclude the backend or Supabase README where applicable. Check the **Detect documentation-only changes** step for the decision and the **Skip expensive validation for documentation** step for confirmation.

Push checks compare the previous and new commit. Pull request checks compare the complete PR against its merge base: adding a docs commit to a PR that still contains code does not bypass validation. New branches, unavailable diffs, manual runs, and merge-queue runs use full validation. Workflow changes and moves of code into documentation also run full validation. This keeps required check names available instead of leaving a path-filtered workflow pending.

Run the detector's unit and temporary-repository tests without external services:

```powershell
python -m unittest discover -s tests -p 'test_ci_changes.py' -v
```

## TMDB smoke checks

These read-only smoke tests check movie and TV search, title details, season episodes, country-specific watch-provider response structure, Breaking Bad US subscription providers, and retrieval of its poster image. Watch-provider information comes from TMDB's JustWatch-powered endpoints; no separate JustWatch API is used. Availability varies, so the tests do not require a particular provider or country to be present. These checks exercise TMDB directly. For OdinStream's backend suite, see [backend setup](../backend/README.md#run-the-test-suite); for deployed API and viewer checks, see [the deployment runbook](../documentation/project/deployment-runbook.md#verification).

1. Install Python 3. No third-party Python packages are required.
2. Obtain a TMDB **API Read Access Token** from https://developer.themoviedb.org/docs/getting-started.
3. Copy `.env.example` to `.env` in the project root if `.env` does not exist. Set `TMDB_READ_ACCESS_TOKEN` in `.env` to your token (no spaces around `=`). The API key is optional and is not used by these tests.
4. From the project root run:

```powershell
python -m unittest discover -s tests -p 'test_tmdb_live.py' -v
```

The local `.env` is ignored by Git. Keep credentials private and never commit them or paste them into chat. The test uses the token in `.env` first and falls back to `TMDB_READ_ACCESS_TOKEN` in the environment. It prints each request and a concise summary of the response, without printing credentials. Without a token, checks are skipped, not passed. Tests make live network requests and can fail if credentials, connectivity, rate limits, or TMDB data change. TMDB requires JustWatch attribution when its watch-provider data is displayed: https://developer.themoviedb.org/reference/tv-series-watch-providers
