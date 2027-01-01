# OdinStream frontend

React with TypeScript and Vite.

## Prerequisites

Node.js 22.12+ and npm. Use a supported Node LTS release.

## Development

From this directory:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. When connected, Discover calls the FastAPI backend at `http://127.0.0.1:8000` by default; production builds default to the same origin. Set `VITE_API_BASE_URL` to the backend origin if different; use HTTPS outside local development. Configure the backend's TMDB token as described in `backend/README.md`. For account and library features, configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in an ignored `frontend/.env.local` file and restart Vite. Use only the public/publishable key, never a service-role or secret key. Configure the frontend origin in Supabase Auth's redirect allow-list; email confirmation and password reset require email delivery. Local Supabase development captures messages in Inbucket at `http://127.0.0.1:54324`. See [the email delivery verification guide](../documentation/project/email-delivery.md) for hosted checks.

## Checks and production preview

```sh
npm run lint
npm test
npm run build
npm run preview
```

The build runs TypeScript checking and writes production assets to `dist/`. Both `dist/` and `node_modules/` are ignored by Git.

`npm test` includes axe checks for navigation, onboarding, and dialogs, plus keyboard checks for dialog focus and cancellation. Run axe in a browser for rendered color contrast. [axe-core browser support](https://github.com/dequelabs/axe-core#supported-browsers)

## Demo and recording

After `npm run dev`, append `/?demo=1#/home` or `/tour.html` to the Vite origin. Both work without credentials. The demo loads the same React screens with [sample data](src/demo). Its watch history stays in session storage for this tab. Use **Demo → Reset sample data** to replay the [walkthrough](../documentation/project/demo-script.md) or **Exit demo** for the connected app.

The [tour](tour.html) is a separate Vite entry with native video controls, captions in the recording and a transcript with chapter links. Keep the video and poster outside the main app’s import graph. When updating the recording, check all six timestamps and the mobile layout. A fresh browser should reach the first chapter without an API request.

## Browser checks

Run `npx playwright install chromium` once, then `npm run test:e2e`. Set `ODIN_CHROMIUM_PATH` to use an existing Chromium-compatible browser. The suite starts its own development server on 127.0.0.1:5182. The phone project emulates an iPhone viewport in Chromium.

## Measuring the initial download

For a first visit, count all the JavaScript Home requests before the viewer interacts with it. The [build check](scripts/verify-build.mjs) totals the distinct scripts and preloads referenced by each generated HTML file. Chrome also requests the Auth client when opening the connected app or the sample catalog when opening the demo. The table includes those extra requests in the Home columns.

| Production build | Main HTML scripts | Connected Home, signed out | Demo Home | Tour |
| --- | ---: | ---: | ---: | ---: |
| [Before route splitting](https://github.com/Jnuso/OdinStream/commit/186bab6) | 721,517 B | 721,517 B | — | — |
| [With the demo and tour](https://github.com/Jnuso/OdinStream/commit/258fe2c) | 563,516 B | 563,516 B | — | 1,238 B |
| [With on-demand Auth](https://github.com/Jnuso/OdinStream/commit/ddbbae1) | 349,820 B | 449,776 B | 370,084 B | 1,238 B |

The connected app saved 271,741 bytes (37.7%) from `186bab6` to `ddbbae1`. The latter adds 99,956 bytes for Auth on connected visits or 20,264 bytes for the demo catalog. These are uncompressed JavaScript file sizes. They exclude images, fonts, CSS, video, API responses and routes opened later. Network transfer size and page-load time vary separately. A dash means the page was absent or its browser requests were not measured.

To reproduce, use a clean checkout of each revision with the same lockfile, Node 24.19.0 and npm 11.17.0. Put the following public placeholders in `frontend/.env.local` and leave error reporting unset. Leaving Auth unconfigured can remove the client from the build.

```sh
VITE_SUPABASE_URL=https://example.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=example-publishable-key
```

From `frontend`, run `npm ci`, `npm run build` and `npm run preview`. Open the printed URL in a clean Chrome profile. Load `/#/home` or `/?demo=1#/home` and wait for Home to settle without navigating. Run this in the browser console to list the requested scripts.

```js
[...new Set(performance.getEntriesByType("resource")
  .map(entry => new URL(entry.name))
  .filter(url => url.origin === location.origin && url.pathname.endsWith(".js"))
  .map(url => url.pathname))]
```

Sum the file sizes of those paths under `frontend/dist` once per page. The older build has one script in `dist/index.html`. On the latest measured revision, the build summary alone only counts the main HTML scripts.

## Install on a phone

Open the deployed HTTPS site in your phone’s browser. In Chrome, use **Install app** from the browser menu when offered. In Safari on iPhone, open **Share** and choose **Add to Home Screen**. The standalone app opens to Home, and shared links can still open a specific title. [Installing a web app](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable#installation_from_the_web)

## Structure

- `src/main.tsx`: React entry point.
- `src/App.tsx`: app navigation and authenticated views.
- `src/components/`: post composer, title artwork, and accessible dialogs.
- `src/data/`: typed API access, authentication, navigation, and in-memory page caches.
- `src/index.css`: global styles and focus treatment.
- `src/DesignSystem.css`: shared application styles.
- `public/`: static assets.

## Profiles and reviews

The frontend uses FastAPI and Supabase Auth for accounts, profiles, following, feeds, and reviews. The post composer supports ratings from 0.5 to 5 stars in half-star increments, with an optional written review and spoiler warning. Viewers can edit or delete their own posts. Profile Overview shows favorites, viewing totals, and recent reviews. Settings groups Profile, Recommendations, People, Data, and Account into accordions. Recommendations saves genre and streaming-service preferences; the title-details country picker stores its choice per browser. Discover service filtering and recommendations remain U.S.-only.

Profiles show the first 30 reviews and offer **Load more reviews** when another page exists. Failed page requests keep the displayed reviews and offer a retry. Changing profiles or sessions ignores late page responses. The owner's in-memory cache retains the first page and its pagination metadata; returning to Overview starts from that page. Offset pagination may shift during concurrent changes; refreshing reloads the newest page.

Feeds also keep loaded posts visible when an older-page request fails. **Retry loading posts** retries that offset. Appended feed and profile pages remove overlapping post IDs. Their final-page buttons remain focusable with `aria-disabled` so keyboard users retain focus and hear the completion status.

Review save/delete dialogs stay open while submitting and reject duplicate submissions. Their submit buttons retain focus during the request; failures keep the draft or confirmation available for retry. Leaving a screen or switching accounts discards obsolete UI completions. Follow-request busy state belongs to the current account, and a late follow failure from a previously opened profile cannot replace the current profile with an error.

Navigation is encoded in the URL hash. Refresh and browser Back/Forward retain the selected feed or profile and Following/Public tab.

## Import a library

Open **Profile → Settings → Data → Import library**. Choose Letterboxd and upload its export ZIP or the `watched.csv` and `watchlist.csv` files, or choose Trakt and upload a History CSV, Watchlist CSV, or both. Movie plays become Watched, and movie watchlist rows become Watchlist. Trakt TV rows need the show's `tmdb_id`, and an episode row also needs `season_number` and `episode_number`. The importer verifies TV rows against TMDB, preserves existing entries, and reports unavailable rows. [Trakt History CSV export](https://forums.trakt.tv/t/only-as-json/52597/2)

## Frontend routes

The app uses hash routes. Links to titles and cast or crew can be opened directly or in a new tab.

| Screen | Route |
| --- | --- |
| Home | `#/home` |
| Library | `#/library`, `#/library/{status}` |
| Viewing stats | `#/stats` |
| Search | `#/search?q={query}`, with optional `type` and `page` |
| Community | `#/community`, `#/community/everyone`, `#/community/messages` |
| Title | `#/title/{movie\|tv}/{id}`, with optional `/progress` for TV |
| Cast & crew | `#/cast-crew/{id}/{acting\|creator\|director}` |
| Profile | `#/profile/me`, `#/profile/{id}` |
| Settings | `#/profile/me/settings/{profile\|taste\|people\|data\|account}` |
| Sign in | `#/account` |

`src/App.tsx` owns session and setup, while `src/AppRoutes.tsx` chooses the screen from the typed route in `src/data/routes.ts`. Title and cast and crew pages live in `src/pages/`. Shared UI lives in `src/components/`.
