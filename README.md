# OdinStream

OdinStream is a movie and TV tracker built with React, TypeScript, FastAPI, PostgreSQL, Supabase Auth, and TMDB. Visitors can browse titles and select a country for watch options. Signed-in viewers can maintain a library, track episodes, publish spoiler-marked reviews, follow public or private profiles, share titles with friends, and get personalized recommendations.

## Main features

- **Search**: one box for movies, shows, cast and crew, and other users (by name or @handle), with an optional filter for your streaming services.
- **Title pages**: details, where to stream, rent or buy in any country, theatrical status, the TMDB rating, reviews, and sharing.
- **Library**: Watching, Watchlist and Watched shelves; pause or stop a show; Letterboxd and Trakt import with a match preview; viewing stats.
- **Episode tracking**: mark single episodes or whole seasons; the next episode appears in Up next on Home.
- **Ratings and reviews**: half-star ratings, spoiler-marked reviews, and episode reviews.
- **Picks**: personal recommendations from favorite genres, titles, cast and crew, ratings and history, with a reason on each and an "On my services" filter.
- **Community**: Following and Everyone review feeds, upvotes and reports, and private messages between mutual followers that can carry a movie, show or episode.
- **Profiles**: public or private visibility, follow requests, block and mute, favorites, and account deletion.
- **Sign-in**: email and password, or Google.

## Technologies

- **Frontend**: React 19, TypeScript, Vite, Vitest and Testing Library, Playwright.
- **Backend**: Python 3.12, FastAPI, psycopg, unittest.
- **Database and auth**: Supabase (PostgreSQL with row-level security, Supabase Auth), pgTAP tests.
- **External data**: TMDB API; watch availability from JustWatch via TMDB.
- **Hosting and CI**: Render (static site and web service), GitHub Actions.

## Run locally

1. Install a supported Node.js LTS release (22.12+ or 24) and Python 3.10+; the local demo seed requires Python 3.11+.
2. Follow [database setup](supabase/README.md) to start the pinned Supabase CLI with Docker and apply migrations. Use a dedicated least-privilege backend login.
3. Follow [backend setup](backend/README.md) to create a virtual environment, install dependencies, configure the API process environment, and start FastAPI on port 8000.
4. Follow [frontend setup](frontend/README.md) to install dependencies and configure the public Supabase URL and publishable key, then run `npm run dev` from `frontend`.

Use [.env.example](.env.example) as a configuration reference. The backend does not automatically load the root `.env`. Keep database credentials, Supabase secret keys, and the TMDB token on the server. Local authentication email is captured on port 54324.

## Verify changes

From `frontend`, run `npm test`, `npm run lint`, and `npm run build`. From `backend`, install `requirements-test.txt` and run `python -m unittest discover -s tests -v` using the virtual environment. For database changes, follow the pinned Docker/Supabase commands in the database guide and run `supabase test db` before review.

The backend unit tests use mocked integrations. The [opt-in local integration suite](backend/README.md#local-auth-and-database-integration) checks real local Auth, SQL, RLS, persistence, captured confirmation/recovery emails, and deletion cascades using isolated generated accounts. It also runs in CI without hosted secrets. The [deployment runbook](documentation/project/deployment-runbook.md) includes public and authenticated hosted smoke checks. The [email guide](documentation/project/email-delivery.md) lists hosted confirmation and recovery checks.

## Sample data

The app needs no sample data: anyone can register and start searching. For local development, `backend/scripts/seed_demo.py` creates three demo viewers (`odin_demo_maya`, `odin_demo_eli`, `odin_demo_nora`) with preferences, saved titles and follows in the **local** Supabase stack. It generates random passwords and writes them to the git-ignored `.secrets/odinstream-demo.json`; no passwords are stored in this repository.

## Known limitations

- The "On my services" filter and recommendations use U.S. streaming availability; other countries are supported only on title pages.
- Watch progress is entered by hand; there is no automatic tracking or new-episode notification.
- The hosted API runs on Render's free tier, so the first request after a quiet period can take about 30 seconds.
- Hosted sign-up confirmation uses Supabase's built-in email, which has a low hourly sending limit.
- Google sign-in works only for accounts added as test users while the Google app is in testing mode.
- Recommendation quality was checked with offline fixtures, not measured with real viewers.
- Catalog and availability data come from TMDB and JustWatch and can change or be missing for some titles.

## Project references

- [Current work and verification](documentation/project/develop-backlog-and-recommendation-plan.md)
- [API contract](documentation/project/api-contract.md)
- [Handoff](documentation/project/handoff.md)
- [Scope and user stories](documentation/project/README.md)
- [Demo script](documentation/project/demo-script.md)
- [Repository contribution guidance](AGENTS.md)

The original proposal and draft backlog are planning history. Use the current work document and API contract to distinguish implemented behavior from outstanding acceptance work. Changes belong on feature branches; promotion to `main` requires a teammate's review. Deployment and secret configuration follow the runbook.

Catalog metadata and images come from TMDB; regional watch availability is provided by JustWatch via TMDB. Discover’s service filter and recommendations use U.S. availability. Availability can change and is not guaranteed.
