# OdinStream

OdinStream is a movie and TV tracker built with React, TypeScript, FastAPI, PostgreSQL, Supabase Auth, and TMDB. Visitors can browse titles and select a country for watch options. Signed-in viewers can maintain a library, track episodes, publish spoiler-marked reviews, follow public or private profiles, share titles with friends, and get personalized recommendations.

## Run locally

1. Install a supported Node.js LTS release (22.12+ or 24) and Python 3.10+; the local demo seed requires Python 3.11+.
2. Follow [database setup](supabase/README.md) to start the pinned Supabase CLI with Docker and apply migrations. Use a dedicated least-privilege backend login.
3. Follow [backend setup](backend/README.md) to create a virtual environment, install dependencies, configure the API process environment, and start FastAPI on port 8000.
4. Follow [frontend setup](frontend/README.md) to install dependencies and configure the public Supabase URL and publishable key, then run `npm run dev` from `frontend`.

Use [.env.example](.env.example) as a configuration reference. The backend does not automatically load the root `.env`. Keep database credentials, Supabase secret keys, and the TMDB token on the server. Local authentication email is captured on port 54324.

## Verify changes

From `frontend`, run `npm test`, `npm run lint`, and `npm run build`. From `backend`, install `requirements-test.txt` and run `python -m unittest discover -s tests -v` using the virtual environment. For database changes, follow the pinned Docker/Supabase commands in the database guide and run `supabase test db` before review.

The backend unit tests use mocked integrations. The [opt-in local integration suite](backend/README.md#local-auth-and-database-integration) checks real local Auth, SQL, RLS, persistence, captured confirmation/recovery emails, and deletion cascades using isolated generated accounts. It also runs in CI without hosted secrets. The [deployment runbook](documentation/project/deployment-runbook.md) includes public and authenticated hosted smoke checks. The [email guide](documentation/project/email-delivery.md) lists hosted confirmation and recovery checks.

## Project references

- [Current work and verification](documentation/project/develop-backlog-and-recommendation-plan.md)
- [API contract](documentation/project/api-contract.md)
- [Handoff](documentation/project/handoff.md)
- [Scope and user stories](documentation/project/README.md)
- [Demo script](documentation/project/demo-script.md)
- [Repository contribution guidance](AGENTS.md)

The original proposal and draft backlog are planning history. Use the current work document and API contract to distinguish implemented behavior from outstanding acceptance work. Changes belong on feature branches; promotion to `main` requires a teammate's review. Deployment and secret configuration follow the runbook.

Catalog metadata and images come from TMDB; regional watch availability is provided by JustWatch via TMDB. Discover’s service filter and recommendations use U.S. availability. Availability can change and is not guaranteed.
