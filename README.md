# OdinStream

A movie and TV tracker for remembering what you watched, where you left off and what to try next.

**[Try the interactive demo](https://odinstreamtest.onrender.com/?demo=1#/home)** · **[Watch the 74-second tour](https://odinstreamtest.onrender.com/tour.html)** · [Explore the code on develop](https://github.com/Jnuso/OdinStream/tree/develop)

<a href="https://odinstreamtest.onrender.com/?demo=1#/home"><img src="frontend/public/tour.webp" width="75%" alt="Desktop Home with Continue watching above two rows of movie picks"></a>
<a href="https://odinstreamtest.onrender.com/?demo=1#/library"><img src="documentation/project/screenshots/library.webp" width="21.7%" alt="Mobile Library with Watchlist, individual watches, ratings and a link to Statistics"></a>

**Try it in a minute.** Open *Signal North*, see why it was picked, then choose **Log watch**. Add an optional 8.3/10 and a private note. Mark the next episode of *The Annex* watched. Open **Library** to see both entries, then **Statistics** for your viewing totals. [Follow the complete walkthrough](documentation/project/demo-script.md).

The demo uses fictional titles, people and streaming options. Changes stay in the current tab. Choose **Demo → Reset sample data** to start over. Both the demo and recording work without an account or a running API.

## What you can do

- **Log individual watches.** A rewatch gets its own date, score and note. Undo can remove that repeat while preserving the original. Log several episodes together and edit them individually later.
- **Keep your place.** Continue watching puts the most recently watched show first. Skipping an episode leaves a gap in history. Hiding a show keeps its history intact. Watching another episode brings it back when there’s more to watch.
- **Rate on your terms.** Use five stars or enter a score from 1 to 10 in tenths. A show can have its own score or display an average of rated episodes. Publishing a review is a separate action.
- **Find the next watch.** Search for movies, shows, actors or directors. Open a preview for the synopsis, reason for the pick, cast and viewing options. Filter by your services or refresh the lineup.
- **Explore your library.** Browse your watchlist, history, ratings and favorites. Statistics breaks down watch time, genres, ratings and rewatches.

The [connected app](https://odinstreamtest.onrender.com/) also supports importing Letterboxd and Trakt data, profiles, reviews, follows and messages. The personal tracker is the focus of this iteration.

## How it works

```mermaid
flowchart LR
  UI["React 19 · TypeScript · Vite"]
  UI <-->|Sign in and refresh| Auth["Supabase Auth"]
  UI -->|Bearer token for personal data| API["FastAPI · Python"]
  Auth -->|Signing keys| API
  API <-->|Viewer-scoped queries| DB["PostgreSQL · Row-level security"]
  API <-->|Titles, credits and availability| TMDB["TMDB · JustWatch data"]
  UI -. Demo only .-> Sample["Fictional catalog · Tab storage"]
```

The [API](documentation/project/api-contract.md) verifies sign-in tokens and catalog IDs and scopes private reads and writes to the signed-in viewer. Episode batches run in one transaction. Stable request IDs make a retry safe. The [sample library](frontend/src/demo) uses the same screens with a local data source and a simplified ranking model.

### How picks change

The [ranker](backend/app/recommendation_signals.py) combines favorites, activity, cast and crew, and genre preferences. A recent 8/10 or higher can seed similar titles. A 6/10 gives the genre a small boost on Home. A score of 4/10 or below can count against similar picks even when the viewer finished the show. Explicit scores override inferences from watch history. A watchlist entry is a weaker sign of interest.

[Home](backend/app/recommendations.py) uses U.S. subscription data for **On my services**. Refresh rotates relevant picks, temporarily lowering recently shown titles so they can return later. Title pages also support other countries. Recommendation quality has been checked with fixtures and sample sessions. Viewer satisfaction has yet to be measured.

## Engineering contributions

OdinStream is a team project. [Jnuso’s tracker work on develop](https://github.com/Jnuso/OdinStream/compare/98cd6bd...ddbbae1) includes the [responsive redesign](https://github.com/Jnuso/OdinStream/commit/be127b2), [episode progress](https://github.com/Jnuso/OdinStream/commit/a6eb848), [batch logging and undo](https://github.com/Jnuso/OdinStream/commit/fff08e6), [recommendation rotation](https://github.com/Jnuso/OdinStream/commit/0ffe1d6) and [account-free demo](https://github.com/Jnuso/OdinStream/commit/02b3093).

[Splitting routes](https://github.com/Jnuso/OdinStream/commit/1a4ebcd) and [loading Supabase Auth on demand](https://github.com/Jnuso/OdinStream/commit/f243d72) helped cut **uncompressed JavaScript for connected Home by 37.7%**, from 721,517 to 449,776 bytes. The demo loaded 370,084 bytes. [Reproduce the measurement](frontend/README.md#measuring-the-initial-download).

## Run locally

For the demo or tour, install Node.js 22.12+ or 24 and run the following commands.

```sh
cd frontend
npm ci
npm run dev
```

Open [the local demo](http://localhost:5173/?demo=1#/home) or [the local tour](http://localhost:5173/tour.html). Use the port printed by Vite if it differs.

For live catalog data and accounts, use Python 3.12 and Docker. Follow the [Supabase setup](supabase/README.md), [FastAPI setup](backend/README.md) and [frontend configuration](frontend/README.md). The root [environment example](.env.example) lists the settings. Keep the database credentials, Supabase secret key and TMDB token on the server. [Local demo viewers](backend/scripts/seed_demo.py) are optional for testing account features.

## Verify changes

| Location | Checks |
| --- | --- |
| `frontend` | `npm test`, `npm run lint`, `npm run build` and [Playwright browser tests](frontend/README.md#browser-checks) |
| `backend` | Install `requirements-test.txt` and run `python -m unittest discover -s tests -v` |
| Local Supabase | [Database tests](supabase/README.md) and [isolated Auth, SQL and privacy tests](backend/README.md#local-auth-and-database-integration) |
| Hosted development | [Deployment and smoke checks](documentation/project/deployment-runbook.md) and [email verification](documentation/project/email-delivery.md) |

A [hosted development check](https://github.com/Jnuso/OdinStream/actions/runs/53031040582) logged a movie with an 8.3/10 rating and a private note, logged a rewatch and verified that Undo preserved the original entry. It checked Statistics, restored the test viewer’s prior state and signed out.

The hosted API may take time to wake up after inactivity. Email delivery has rate limits and Google sign-in is limited to test users. Tracking is manual. Catalog metadata and images come from TMDB, with watch availability from JustWatch via TMDB. Listings can change or be incomplete.

[Design decisions](documentation/project/design/README.md) · [Project scope](documentation/project/README.md) · [Backlog](documentation/project/develop-backlog-and-recommendation-plan.md) · [Handoff](documentation/project/handoff.md) · [Contribution guide](AGENTS.md)

Changes to `main` require a teammate’s review.
