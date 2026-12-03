# Odin Stream project handoff

Entries are newest first. Older sections retain the evidence and open issues from that review; use the latest entry for current status.

## December 3 Library recovery follow-ups

[PR #30](https://github.com/Jnuso/OdinStream/pull/30) rejects repeated, backward, fractional, or unsafe continuation offsets during title-status lookups. Failed checks keep saves disabled and expose the existing retry, which restarts from the first Library page. All five malformed-offset regressions failed before the guard and pass afterward.

Pausing or resuming a show moves its row between Watching and Paused. Focus now returns to the Library heading when the focused row is recreated, while preserving focus if the viewer moved elsewhere during the save. Native browser checks verified both actions. Episode-review deletion confirmations identify the season/episode, and Stopped status feedback matches the Library view. The API contract now describes service search and reversible upvotes.

Safety settings also clear an obsolete list-load error after a pending Unblock or Unmute succeeds during token renewal; both new regressions failed before the fix. All **380 frontend tests**, TypeScript, production build, and lint pass. Backend code and schema are unchanged in this batch; remote frontend/backend checks passed at `fe1d8b7`. Docker remained stopped, and the temporary browser/server were closed after verification.

## December 3 develop integration and interaction recovery

PR #27 has merged. The remaining native stack is [#29](https://github.com/Jnuso/OdinStream/pull/29) → [#30](https://github.com/Jnuso/OdinStream/pull/30), based on develop. PR #30 was rebased onto the updated #29, preserving episode reviews, reversible upvotes, author pictures, the Library redesign, and streaming-service selection. Conflict resolution retains both upvote callbacks and persisted-deletion notifications, plus pagination and session-renewal tests.

Completed upvotes now update the same viewer after token renewal, invalidate the active cache, and survive late pre-save feed reads. Switching viewers discards the old completion. The combined branch passed **366 frontend tests**, **289 backend tests**, TypeScript, production build, and lint before the subsequent streaming-picker fix; frontend/backend CI also passed at `367350e`.

Streaming-service search and catalog retries now focus the search field before removing the Retry button. Both regressions failed before the fix; all 26 focused picker/preferences/setup tests and TypeScript pass afterward. A native browser fixture verified focus during loading and after results arrive for both retry paths. A further regression covers leaving Activity, renewing the session, and returning before the upvote completes: persisted votes now notify the account-scoped social cache even after the original screen unmounts. Final local validation passes **369 frontend tests**, **289 backend tests**, TypeScript, production build, and lint. Final-head checks are tracked in the PR. No new migration was introduced by these fixes; the upstream migrations retain their own develop CI evidence. Hosted acceptance remains separate.

## December 2 session recovery and latest develop integration

[PR #30](https://github.com/Jnuso/OdinStream/pull/30) now also prevents late safety reads from overwriting completed block/mute changes, preserves pending follow approvals across token renewal, and keeps connection dialogs open for the same viewer. Completed review deletions refresh account caches after navigation, including active viewing statistics. Connection pagination retains keyboard focus through loading, retry, and the final page.

Native stack #28 retains #25 → #27 → #29 → #30. Develop `1064b0f` was merged into the bottom layer and the official GitHub stack CLI rebased the upper layers. Share-dialog conflict resolution preserves both mounted-request safeguards and the new focus/retry behavior; both sets of regression tests remain. Demo and test instructions retain the upstream rehearsal and local browser-suite guidance.

The combined tree passes **344 frontend tests**, **267 backend tests**, TypeScript, and the production build. Native browser checks also verified mute and follow saves during token renewal, persistent connection dialogs, and focus through connection pagination. Hosted signed-in acceptance, email delivery, monitoring, and disposable-viewer smoke configuration remain release follow-ups. The newly added upstream Playwright suite has not yet been run in this worktree.

## December 2 reviewed promotions and follow recovery

[PR #26](https://github.com/Jnuso/OdinStream/pull/26), [PR #24](https://github.com/Jnuso/OdinStream/pull/24), and [PR #23](https://github.com/Jnuso/OdinStream/pull/23) were reviewed, approved, and merged in that order. PR #24's single stylesheet conflict was resolved by preserving both spoiler/country-picker controls and the newer Library styles. Its reconciled tree passed 205 frontend tests, 256 backend tests, TypeScript, the production build, and GitHub database checks. PR #23's final frontend/backend checks passed before promotion to main at `5f5f9ee`.

The remaining native stack #28 is now #25 → #27 → #29 → [#30](https://github.com/Jnuso/OdinStream/pull/30), based on develop. After the promotion merges, the bottom layer was synchronized with develop and the official GitHub stack CLI restacked the follow-ups. All three existing layers retained identical file contents. PR #25 is mergeable again; these follow-up PRs remain unmerged.

PR #30 keeps suggested follow actions guarded until refreshed server status arrives, prevents stale actions after read failures, and recovers on retry without duplicating the saved write. Focus remains on pending actions and returns to the stable Find people heading after retry. All 287 frontend tests, TypeScript, build, and lint pass; native browser checks confirmed refresh failure, retry, and keyboard focus. Remote checks are tracked in the PR. Hosted acceptance, email delivery, monitoring, and disposable-viewer smoke configuration remain separate release work.

## December 2 PR 27 review fixes

[PR #27](https://github.com/Jnuso/OdinStream/pull/27) collects the follow-up fixes in separate commits. Native GitHub stack #28 orders ready-for-review [PR #25](https://github.com/Jnuso/OdinStream/pull/25) before #27, with `develop` as the stack base. Manage their dependency through the native stack rather than manually retargeting #27. It fixes loading-layout scroll restoration and stores separate scroll positions for repeated visits to the same route. Native browser traversal preserved two Library positions (approximately 630px and 1,259px) and the intervening title position (2,944px).

Successful cast/crew favorites, episode marking/unmarking, and block/mute changes now notify their account-scoped caches even after leaving the screen. Redirects, focus, and panel state remain mounted-only. Suggested follows reject duplicate clicks before React renders the busy state. Enter in the review title search now searches instead of submitting a review for the previous title; a native browser check confirmed the draft and rating survive without publishing.

Combined validation passes **284 frontend tests** and **260 backend tests**. TypeScript, production build, and lint pass with **13 existing warnings**. GitHub [frontend](https://github.com/Jnuso/OdinStream/actions/runs/46975584773) and [backend](https://github.com/Jnuso/OdinStream/actions/runs/46975584475) checks passed at `085c1d9`, which contains all seven fixes. Subsequent documentation-only changes have their own CI runs. No database or deployment changes were made. Hosted acceptance and the missing disposable-viewer smoke configuration remain open.

## December 2 scroll restoration follow-up

The separate `codex/scroll-restoration` branch follows ready-for-review PR #25. History restoration previously disconnected its layout observer as soon as the outgoing page was tall enough to reach the destination position. A subsequent loading skeleton could then clamp the position to zero. Keep observing through the existing two-second restoration window, and stop immediately on wheel, touch, pointer, or scroll-key input. Ignore queued observer callbacks after cancellation.

All **281 frontend tests**, TypeScript, and lint on the changed files pass. A local browser harness importing the actual router verified Back at approximately 630px and Forward at 2,944px while both routes briefly collapsed to a short loading layout and expanded again. This closes the reproduced asynchronous-layout failure; full hosted signed-in acceptance remains separate. No database or deployment change was made.

## December 2 sharing and CI review

The review branch now includes develop `d054bb0` (text sharing and optional profile links) and [PR #26](https://github.com/Jnuso/OdinStream/pull/26) (CI coverage and dependency audits). The combined branch passes **280 frontend tests**, **260 backend tests**, TypeScript, the production build, and lint with **13 existing warnings**. Both frontend and backend dependency audits report no known vulnerabilities.

Sharing checks cover public preview URLs, malformed profile hints, SMS links, and returning to the shared profile after sign-in. PR #26 adds pooled-connection rollback/row-factory restoration, readiness-log redaction, and import retry/token-renewal/cancellation checks. No additional application defect was confirmed in this batch.

GitHub independently passed PR #25's frontend, backend, database-migration, and real local Auth/database integration checks at `2528acf`. Later commits still need their own remote checks. The development post-deploy smoke run for `d054bb0` passed its public probe but could not run the required viewer probe because its four `SMOKE_*` account configuration secrets were unset. A project administrator must configure the documented disposable viewer directly in GitHub; do not put its credentials in repository files or chat. This is a hosted acceptance gap, not evidence of a failed public deployment. The previous history-scroll follow-up remains open.

## December 2 pull request integration review

[Draft PR #25](https://github.com/Jnuso/OdinStream/pull/25) targets develop. Review covered the navigation/branding promotion in PR #23, the main-to-develop adaptation in PR #24, and the subsequent `380d9ff` Library redesign. Their code is reconciled on the feature branch; no shared branch was merged or deployed.

The routed title and cast pages retain the earlier pagination, privacy-save, preference-cache, spoiler, and focus fixes. Additional fixes serialize title saves before React rerenders, retain saves across token renewal, invalidate the active account's current library cache, refresh Inbox badges after navigation, and restore follow-request focus when fast responses skip the busy render. The latest Library integration preserves these guards around direct watch actions, removal/Undo, and review lookups. Its upstream progress/library notifications also address the earlier viewing-statistics refresh concern.

Final combined verification passed **273 frontend tests**, **257 backend tests**, TypeScript, the production build, and lint with **13 existing warnings**. Signed-in local browser checks verified routed title save focus, watch countries, Taste service choices, and mobile width. The older 220 SQL assertions and three real Auth/API integration results below remain the latest database acceptance evidence; no schema change was added in this review.

One browser follow-up remains: history scroll-restoration tests pass, but automated browser Forward navigation still returned to the top. Keep this open for full browser verification rather than treating the unit result as browser acceptance. Hosted signed-in/email/monitoring checks and teammate approval also remain open. Temporary browser users and the runtime login were removed and the isolated QA project stopped.

## December 2 browser review

The branch now includes develop's `d386ec8` wordmark and favicons and is published at [codex/mvp-completion](https://github.com/Jnuso/OdinStream/tree/codex/mvp-completion). Older no-push notes below describe the preceding local session. GitHub frontend and backend push checks passed for `6336894`.

Browser testing used temporary accounts on isolated local Auth/PostgreSQL with fixture catalog data, plus a read-only visitor pass against the deployed development site. Local checks at 390px covered preferences, favorites, title saves, spoiler reviews, long review wrapping, library status, and statistics. The deployed visitor pass covered live Severance search, watch options, and season episodes without overflow. This does not verify hosted signed-in acceptance or deploy the branch.

Fixed during review:

- Submitted profile saves finish privacy writes after navigation; confirmed preference saves update the originating account's cache after the editor closes.
- Title saves completing across token renewal recheck the library instead of leaving the dialog stuck on Checking library.
- Preference saves retain keyboard focus. Settings clarify that streaming recommendations use U.S. availability while this branch's title details support other countries.
- Favorites search fields retain full width rather than inheriting checkbox dimensions: 264px on mobile and 574px on desktop. Add/remove actions preserve pending focus and focus the selected favorite or search after completion without overriding focus moved elsewhere.
- Review validation identifies and focuses the missing title or rating. The mobile statistics return button stays on one line.

Verification passed 226 frontend tests with four workers, TypeScript, the production build, and lint with 13 existing warnings. An unrestricted parallel run had two focus-test failures; both passed individually and in the bounded full run. Backend and SQL code did not change. Temporary browser accounts and the runtime login were removed.

The deployed public streaming-service endpoint returned 339 names. The Netflix-only local list was fixture data.

## Current branch review

`codex/mvp-completion` was created from develop at `ad7c1f5` and now includes fetched develop `e101807` and main `b1756e7` through local integration commits. It adds review pagination and recovery, account/profile transition fixes, keyboard-focus fixes, frontend lint in CI, real local Auth/database integration checks, and reconciled documentation. The [current work review](develop-backlog-and-recommendation-plan.md#december-1-implementation-and-verification-review) records remaining hosted acceptance work.

PRs #18/#19 and [PR #21](https://github.com/Jnuso/OdinStream/pull/21) are merged. This branch preserves develop’s latest Overview and Settings redesign alongside main’s spoiler-marked reviews and watch-country selection. The two upstream histories are reconciled locally; promotion still requires a reviewed PR and teammate approval.

Current combined-branch checks passed 215 frontend tests, 257 backend unit tests, 220 database assertions, and all three real local Auth/API integration paths. TypeScript, the production build, and lint passed with 13 existing warnings. Earlier checks also passed nine smoke-logic tests, the offline recommendation scorecard, visitor browser paths, and public development Render smoke. Signed-in hosted smoke remains unverified because disposable-account credentials were not configured. The dependency audit found no known advisories across 29 backend packages. The new local integration CI workflow awaits its first GitHub run; the hosted smoke workflow had zero runs at inspection. Work is committed locally; no push, shared-branch merge, hosted migration, or deployment was performed.

## Signed-in local browser acceptance on December 1, 2026

The browser ran against temporary accounts on the isolated QA Auth/PostgreSQL stack and a generated least-privilege API login. Catalog responses were fixtures; these results do not verify hosted configuration or live TMDB availability.

- A saved movie persisted after reload, and the signed-in library rendered at 390px.
- A private profile hid its reviews before approval. The owner approved a request in Settings, and the follower then saw its reviews in the following feed and profile. Both owner and follower loaded 30 then 35 reviews. An injected older-page HTTP 503 preserved the 30 visible reviews and Retry focus; retry loaded all 35 and cleared the error.
- Mutual followers sent and received a title share. The receiver saw the note, handled an already-saved title, marked the share seen by opening it, and dismissed it. The final dismissal retained focus on Shared titles.
- Marking a season persisted after reload. Undoing episode two left episode one watched and selected episode two as next.
- Mute, block confirmation, and Settings unblock/unmute completed. Blocking removed both follow relationships. Removing the final safety entry retained focus on its heading.
- After integrating both upstream branches, Overview still loaded all 35 reviews, the combined Profile editor saved successfully, and People approval retained heading focus. Account kept its danger zone collapsed. The redesigned Settings fit at 390px without horizontal overflow. A selected watch country persisted across reload and reopening a title; a follower’s spoiler review remained hidden until explicitly revealed, while its author could read it.

Browser-discovered fixes preserve focus after title saves, final follow approvals, and inbox dismissals. Settings sections have distinct account-scoped React keys. Regression tests additionally cover obsolete episode/library writes, duplicate submissions and reports, people-favorite token renewal, overlapping Auth requests, and stale recovery completions. Keyboard sign-in reached Home against real local Auth, and both full and compact spoiler reveals focused the newly visible review text. These guards were carried into the new combined Profile editor and Settings accordions. The merged branch passed the complete checks listed above; the earlier scratch compatibility checks are superseded by those results.

The temporary accounts and API login were removed, browser/Vite/API processes closed, and only the isolated QA Supabase project stopped. The existing local project remained running. No hosted account, database, or deployment was changed.

## Develop verification on December 1, 2026

The development Render frontend, API health and readiness endpoints, and a sampled catalog title returned HTTP 200. The first health check took 28 seconds, followed by 0.22 seconds for a repeat request. Backend TMDB responses use a shared catalog cache, and the local develop changes add a three-minute per-viewer recommendation cache. [Deployment runbook](deployment-runbook.md)

Signup confirmation and password recovery passed on an isolated local Supabase project with Mailpit. The local develop work also includes a repeatable three-viewer seed, a verified Chromium install manifest, and an authenticated deployment smoke mode. Hosted email delivery, the automatic post-deploy workflow, and hosted error tracking still need deployment configuration or verification. [Email verification](email-delivery.md) · [Demo script](demo-script.md)

## Original planning status (historical)

The repository is https://github.com/Jnuso/OdinStream. Initial planning documents, the draft backlog, and TMDB live checks were prepared on `test/tmdb-api`. The original handoff recorded `main` at `4b010a2` and unintegrated frontend prototype branches. This describes the early planning snapshot; current application profiles, posts, follows, and preferences use the API and Supabase rather than those fixtures.

## Planning and design

Start with [the planning overview](README.md), which links the current scope, decisions, user stories, collaboration guidance, backlog, and Figma sketches. Public profiles, following, and public and following feeds are included in the MVP. The initial scope excluded spoiler controls; PR #21 subsequently added spoiler-marked reviews. Kanban is the chosen workflow. The backlog is a draft for review and has not been transferred to Trello; the direct Trello connection was returning errors. The user created a board at https://trello.com/b/zJ40oEY3/odinstream and asked that cards remain unassigned initially.

The project proposal and presentation are in this folder. They differ in some assignments and dates; the collaboration document records the presentation's assignments and timeline as initial guidance. Resolve the remaining questions in the scope document with the team rather than assuming a decision.

## TMDB checks and credentials

`tests/test_tmdb_live.py` exercises sampled TMDB search, details, episodes, provider availability, and image retrieval. The checks passed using a locally configured token; see `tests/README.md`. `.env` is ignored and must not be committed or shared. `.env.example` contains placeholders only. API tests are not a substitute for testing the application integration.

## Repository guidance

`AGENTS.md` describes the agreed commit convention: `type: description`, without sequential numbers. Commit and push only when authorized. Course requirements are in `documentation/guidelines/4095/`; the general guides under `documentation/guidelines/other/` are optional reference material synthesized from earlier course materials. Preserve teammates' changes and check the remote before editing.

## Deployment snapshot

For the current Render URLs and deployment procedure, see the [deployment runbook](deployment-runbook.md). The snapshot below describes the original MVP handoff.

The MVP is implemented on branch `deploy/mvp` (PR #11) on top of `main`: live TMDB Discover,
Supabase Auth accounts and preferences, the personal library with episode tracking, profiles,
ratings/reviews, public and following feeds, and recommendation endpoints. The social prototype's
fixtures and local storage are removed.

- **Database:** hosted Supabase project `vpzqsjrzesxnotprfotg` (Postgres 17, West US/Oregon) has every migration applied. The API connects as the least-privilege `odin_api_login` login (member of `odin_api`, `NOINHERIT`, no bypass RLS) over the session pooler `aws-1-us-west-2.pooler.supabase.com:5432`.
- **API:** `backend/` deployable with `render.yaml` (Render free web service, root `backend`, health check `/health`). Required secrets: `SUPABASE_URL`, `DATABASE_URL`, `TMDB_READ_ACCESS_TOKEN`. `CORS_ORIGINS` is pinned to the frontend origins in the file.
- **Frontend:** builds with `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and `VITE_API_BASE_URL`.
- **Identity:** Supabase issues ES256 tokens, verified through the project's JWKS endpoint, so no `SUPABASE_JWT_SECRET` is needed.
- **Known gaps:** email verification and password reset need an SMTP provider before they work end to end; Render has not been provisioned yet; TMDB responses are not cached; the recommendations endpoint caps itself at six de-duplicated discover pages fetched concurrently.

New API routes: `/api/feed`, `/api/profiles`, `/api/profiles/{id}`, `/api/profiles/{id}/posts`, `/api/profiles/{id}/follow`, `/api/me/profile`, `/api/titles/{media_type}/{tmdb_id}/posts`, `/api/posts/{id}` and `/api/me/recommendations`.
