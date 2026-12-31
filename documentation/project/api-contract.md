# OdinStream API contract

**Status: working implementation contract for the local backend integration branch.** This records the interfaces currently used by Medha's backend and frontend plus the setup, privacy and progress changes on this branch. It is for team review before merging. It does not claim that this branch has been deployed or that every proposed feature has been completed.

We kept the existing frontend-compatible routes and shapes rather than renaming them solely to match the earlier proposal. Remaining gaps and deliberate tradeoffs are listed below. Supabase handles signup, confirmation, sign-in, password recovery and session refresh; the browser sends its access token to FastAPI as `Authorization: Bearer <token>`. Catalog routes are public unless noted. All other routes below require a completed account setup and a verified token; setup and account deletion are exceptions. IDs are UUIDs for app records and numeric TMDB IDs paired with `movie` or `tv`.

## Errors

Application errors return `{"error":"code", "message":"Readable message"}`. Validation errors use the same fields plus `"details": [{"field":"query.page", "message":"..."}]`. This preserves the existing frontend's use of `message`. `401` means authentication failed; `403` means access is forbidden or setup is incomplete; `404` means the resource or verified TMDB title does not exist; `409` means a conflict; `422` means invalid input; `429`, `502` and `503` can indicate upstream limits or failures. A catalog outage must not be treated as a missing title or create an unverified saved item or post. Framework HTTP errors use the same top-level fields with code `http_error`; unexpected server failures are not yet standardized.

## Catalog and search

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/api/catalog/search?query=...&page=1` | Public TMDB multi-search. `items` contains movies and TV only; `page` and `total_pages` are TMDB search pages. |
| GET | `/api/me/catalog/search?query=...&page=1` | Signed-in search filtered to titles included with the user's selected services in the US. Requires at least one saved service. Each match includes a `subscription_providers` list of the matching provider names when TMDB supplies them. |
| GET | `/api/catalog/{movie_or_tv}/{tmdb_id}?region=US` | Public title metadata including nullable `backdrop_path`, seasons, and streaming, rental, and purchase providers for one country (two-letter ISO 3166-1 code, default `US`). |
| GET | `/api/catalog/{movie_or_tv}/{tmdb_id}/availability?region=GB` | Watch options for another country without reloading the rest of the details. Reuses the cached TMDB title response. |
| GET | `/api/catalog/tv/{tmdb_id}/seasons/{season_number}` | Public episode metadata including nullable `still_path` for each episode. |

`GET /api/catalog/streaming-services/popular` returns the default U.S. service choices as `{ "items": ["Netflix", ...] }`. `GET /api/catalog/streaming-services?view=directory` returns the selectable service directory, and `/api/catalog/streaming-services/search?q=...` returns up to 12 matches (query limit 100 characters). Without `view`, the original service-list endpoint returns the ranked provider list. Search and the directory can depend on TMDB availability; the popular list supplies the default choices without a catalog lookup.

The `availability` object (and the `/availability` response) contains `region`, `link` (TMDB watch-options page for that country, or null), `flatrate`, `rent`, `buy` (provider names), and `available_regions` (sorted country codes with provider or theatrical release data). Movie responses can include `theatrical` with `status: "upcoming"` and an ISO `release_date`, or `status: "in_theaters"` when the movie appears in TMDB's regional Now Playing list after its local opening. Theater listings are country-level and do not include local showtimes. The panel falls back to its missing-data message when no watch options or theater status are available. The country picker stores the viewer's choice in browser storage and works for visitors. Discover's streaming filter and recommendations remain U.S.-only.

Message fields are `id`, `sender_id`, `from_me`, `body` (or null), `title` (or null: `media_type`, `id`, `name`, `poster_path`, `release_date`, and `episode` with `season_number`, `episode_number`, `name`, or null), `created_at`, and `read_at` (set when the recipient opens the chat). Profiles also include `follows_viewer`; the frontend shows **Message** when both `viewer_follows` and `follows_viewer` are true.

Search item fields are `id`, `media_type`, `name`, `release_date`, `overview`, and `poster_path`. A filtered search checks subscription (`flatrate`) availability for results on each TMDB search page. Its page counts describe the unfiltered search, so a filtered page can be empty even when later pages contain matches. Missing US provider data excludes a title from filtered results; lookup failures return an error instead of silently hiding results. Search normally shows all titles, regardless of services. Availability may be incomplete or change, and displayed availability is not a guarantee.

## Title sharing

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/s/{media_type}/{tmdb_id}` | Public HTML with TMDB preview metadata and a redirect to `/#/title/{media_type}/{tmdb_id}` on the first configured `CORS_ORIGINS` frontend. |
| GET | `/api/me/share-friends` | Lists approved mutual follows with `limit`, `offset`, and `next_offset`. Each item has `user_id`, `display_name`, and `handle`. |
| POST | `/api/titles/{media_type}/{tmdb_id}/shares` | Accepts `recipient_ids` (up to 10) and an optional `note` (up to 280 characters). Verifies the title and each friendship, then returns `201` with `sent` and `already_sent` counts. |
| GET | `/api/me/shares` | Returns inbox `items` newest first, with `unseen_count` and `next_cursor`. Pass `unseen_only=true` for unseen items and use both `before` and `before_id` from the cursor for the next page. |
| POST | `/api/me/shares/{id}/seen` | Marks the recipient's share seen and returns `204`. |
| DELETE | `/api/me/shares/{id}` | Dismisses the recipient's share and returns `204`. |
| GET | `/api/me/messages/unread` | Returns `{"count": n}`, unread messages sent to the viewer, for the navigation badge. |
| GET | `/api/me/conversations` | Lists chats newest first with `limit`, `offset`, and `next_offset`. Each item has `friend` (`id`, `display_name`, `handle`, `has_picture`), `last_message`, `unread_count`, and `can_message`. |
| GET | `/api/me/conversations/{user_id}/messages` | Returns `friend`, `can_message`, `items` newest first, and `next_cursor`; pass both `before` and `before_id` for older messages. `404 conversation_not_found` when the person is unavailable (blocked or not set up) or there is no history and no friendship. |
| POST | `/api/me/conversations/{user_id}/messages` | Sends `{"body": "...", "title": {"media_type", "tmdb_id", "season_number"?, "episode_number"?}}`; either part may be omitted but not both. Titles and episodes are verified with TMDB and stored as snapshots. Friends only (`403 message_friend_required`); 30 sends a minute per caller and 120 per friend per 10 minutes (`429`). Returns the message (`201`). |
| POST | `/api/me/conversations/{user_id}/read` | Marks that friend's messages to the viewer read and returns `204`. |

The send endpoint allows 20 requests per minute per client IP and 10 new shares per sender-recipient pair in an hour. A batch that includes an ineligible recipient or exceeds a recipient's quota fails as a unit. Public preview URLs contain the media type and TMDB ID. The share sheet and clipboard use that URL.

## Accounts and setup

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/api/me/setup` | Returns `{"setup_complete": boolean}`; available before setup. |
| PUT | `/api/me/setup` | Requires `username` and `visibility`; accepts optional `favorite_genres` and `streaming_services` arrays. Saves all in one transaction. |
| GET | `/api/me` | Returns the verified owner's `id` and `email`. |
| GET / PUT | `/api/me/preferences` | Gets or replaces `favorite_genres` and `streaming_services`, currently arrays of supported display names. |
| DELETE | `/api/me` | Accepts `{"password":"..."}`, reauthenticates and requests deletion from Supabase Auth. Accounts that sign in only with Google send `{}` instead; they must have completed a Google sign-in within 10 minutes or receive `401 reauthentication_required`, and password accounts sending `{}` receive `422 password_required`. Returns 204 only on success. See [Google sign-in](google-sign-in.md). |

New users must explicitly choose public/private and a unique username before accessing signed-in app features. Usernames preserve case but are unique case-insensitively; they allow 3–30 ASCII letters, digits, dots or underscores. Incomplete profiles are private and hidden. Existing accounts keep their visibility when migrated. Account deletion is tested with both mocked calls and real isolated local Auth/PostgreSQL. An already-issued token still passes local JWT checks after deletion, but the setup guard rejects protected app access when its profile is absent. Hosted deletion and external-data review remain required.

## Library and episodes

`GET /api/me/saved-titles` returns `{"items":[...]}` with optional `media_type` and `status` filters. It uses `limit` (default 20, maximum 50) and `offset`, returns `next_offset` (or null), and orders by creation time, newest first. Each item contains `id`, `media_type`, `tmdb_id`, `status`, `created_at`, and `updated_at`; the frontend loads metadata separately. A metadata outage must not remove saved records.

`POST /api/me/saved-titles` accepts `media_type`, `tmdb_id`, and `status`; it verifies the title with TMDB and returns 201. `PATCH /api/me/saved-titles/{id}` changes status and returns 200. `DELETE /api/me/saved-titles/{id}` returns 204. Movies allow `watchlist`, `watched`; TV allows `watchlist`, `watching`, `completed`, `paused`, `dropped`. Any valid transition is allowed; an owner cannot access another user's entry.

| Method | Route below `/api/me/saved-titles/{id}` | Behavior |
| --- | --- | --- |
| GET | `/episodes` | Returns `items` of `{season_number, episode_number}` and `last_watched` (or null). |
| PUT / DELETE | `/seasons/{season}/episodes/{episode}` | Mark or unmark an episode, returning 204. |
| PUT / DELETE | `/seasons/{season}/episodes` | Mark or clear an entire season, returning 204. |

Adding watched marks verifies the episodes with TMDB; removing marks works without TMDB. Progress survives removing and re-adding a show and is removed with the account. The episode with the latest watch date is last watched, with mark order breaking ties. Unmarking it falls back to the latest remaining episode. Bulk-marking a season gives the final episode the latest order for that date. The frontend computes the following episode from metadata and reports when it cannot do so.

### Private journal

These routes live under `/api/me`. Only the authenticated owner can access private notes, scores and viewing dates. Logging creates a viewing without publishing a review.

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/collection` | Returns titles with progress, Watchlist, favorites, latest ratings and compact ranges of watched episodes. Follow `next_offset`. |
| GET | `/watches` | Returns individual plays. Filter by `media_type`, `tmdb_id`, `q` or `rated`. Sort by `recent`, `oldest`, `rating` or `name`. |
| POST | `/watches` | Send a new UUID `id`, `media_type` and `tmdb_id`. TV also requires `season_number` and `episode_number`. Reusing the same ID and coordinates returns the original play. |
| PATCH | `/watches/{id}` | Change any of `rating`, `note` or `watched_at`. Set a field to `null` to clear it. |
| DELETE | `/watches/{id}` | Remove one play. Add `?undo=true` to restore the previous library state if no subsequent activity supersedes it. |
| POST | `/watches/batch` | Verify a single season and record 1–100 distinct episodes in episode order in one transaction. Returns 201 with `items`. |
| POST | `/watches/batch/undo` | Resubmit the original selection to remove only those plays. Returns 204, including a repeated undo. A partial match or a new rating or note returns 409. |
| PUT / DELETE | `/show-ratings/{tmdb_id}` | Set an overall `rating` or revert to the episode average. |
| PUT / DELETE | `/watchlist/{media_type}/{tmdb_id}` | Queue or unqueue without erasing existing plays. |
| GET | `/statistics` | Choose `week`, `month`, `year` or `all` for `period` and an IANA `tz` to group plays in the viewer’s local time. |

Scores range from 1 to 10 in tenths. A watch can have a private note of up to 2,000 characters. Omit `watched_at` for the current time, send a timestamp with an offset for a known date, or send `null` for an unknown date. Unknown dates sort by the time of logging. A rewatch gets a fresh UUID and preserves the previous play.

An example batch request for two nonconsecutive episodes follows. Reuse these IDs for retries and Undo.

```json
{
  "tmdb_id": 1396,
  "season_number": 1,
  "episodes": [
    { "episode_number": 1, "id": "f81e801e-14ac-4c31-8b2a-4c65762b4a37" },
    { "episode_number": 3, "id": "e69be135-9e26-433c-9b5a-8bbd396ef913" }
  ]
}
```

### Library import

Both routes require a signed-in account with completed setup and accept a JSON `rows` array of 1–25 items. They share a limit of 30 requests per minute per IP. The browser reads the Letterboxd ZIP or CSV files, or Trakt History and Watchlist CSVs, and sends only the fields below. A movie row from Trakt with a valid `tmdb_id` goes directly to commit verification; rows without one use the same title and year matching as Letterboxd.

| Route | Request row | Response |
| --- | --- | --- |
| `POST /api/me/import/match` | `name` (1–200 characters), `year` (1870–2100), `status` (`watched` or `watchlist`) | `results` in request order. Each result contains `state` (`matched`, `review`, or `not_found`) and `candidates` with `tmdb_id`, `name`, and nullable `year`. |
| `POST /api/me/import/commit` | `media_type` (`movie`), positive `tmdb_id`, `status` (`watched` or `watchlist`) | `inserted`, `skipped`, and `unavailable` (TMDB IDs that no longer exist, included in `skipped`). |
| `POST /api/me/import/tv` | Positive show `tmdb_id`. Episode history also supplies `season_number` and `episode_number`, with optional `episode_tmdb_id` and timezone-qualified `watched_at`. | `shows_added`, `episodes_added`, and `unavailable` (zero-based row indexes). |

The commit route verifies movie IDs before writing. Temporary TMDB failures leave the batch safe to retry. Existing entries keep their original status, and duplicate rows in a batch prefer `watched` for new entries. Imports save library entries with the database's normal creation time.

The TV route verifies show and episode metadata before writing. New TV titles default to Watchlist for show rows and Watching for episode history. Existing statuses and episode marks are preserved. A confirmed historical play keeps its supplied watch date, and the last-watched episode uses that date with the database’s mark order as a tie-breaker.

On Home, Continue Watching skips episodes that already have watched marks when it looks for the next episode to mark.

## Viewing stats

`GET /api/me/stats?offset=0` returns exact `titles`, `movies`, and `shows` counts for the signed-in viewer. A title counts when a movie is marked Watched, a show is marked Completed, or a show has a watched episode. A completed show with episode history counts once. `ratings` contains `{ "stars", "count" }` across the viewer’s posts and is included on the first page.

`catalog` contains estimated `minutes`, genre counts, and the number of titles with each type of catalog metadata. TV estimates use TMDB’s typical episode runtime or its latest episode runtime. For a completed show the estimate covers the reported episode total and any separately marked specials. Each catalog batch covers up to 16 titles ordered by recent activity. Follow `next_offset` to add older titles. Catalog gaps can reduce runtime and genre coverage while database counts remain available.

## Profiles, posts, and feeds

`GET /api/me/profile` and `GET /api/profiles/{id}` return a profile containing `id`, `display_name`, `handle`, `bio`, `visibility`, counts, `viewer_follows`, `viewer_requested`, and `can_view_posts`. `PATCH /api/me/profile` replaces display name, handle, and bio. `PATCH /api/me/profile/visibility` accepts `{"visibility":"public"}` or `"private"`.

`GET /api/profiles` returns suggested profiles with `limit` (default 5, maximum 20). With `q` (up to 100 characters; a leading `@` is ignored) it instead searches display names and handles, case-insensitively, listing an exact handle match first, then names or handles that start with the text, then other matches. Blocked accounts and unfinished profiles never appear; private profiles appear by name and handle only. The header search shows matching users above title results and under a Users filter (`#/search?q=…&type=user`); signed-out visitors are asked to sign in. `GET /api/profiles/{id}/posts` returns `items` and `next_offset` (or null) and uses `limit` (default 30, maximum 50) and `offset`. The profile UI loads older reviews on request, retains the displayed reviews when that request fails, and offers a retry. Unauthorized access to private profile posts returns 403.

`PUT /api/profiles/{id}/follow` follows a public profile or requests to follow a private one; `DELETE` on the same route unfollows or cancels. Both return 204. Inspect the profile's relationship fields to see the resulting state. `GET /api/me/follow-requests` lists incoming requests with `limit` (default 20, maximum 50), `offset`, and `next_offset`; `POST /api/me/follow-requests/{requester_id}/approve` and `/decline` resolve them; `DELETE /api/me/followers/{user_id}` removes a follower. Resolution/removal returns 204. When a private profile becomes public, pending requests are approved; changing to private retains existing followers.

`GET /api/feed?scope=public|following` returns `items` and `next_offset` (or null), with `limit` (default 30, maximum 50) and `offset`, newest first. Private posts never appear in the public feed. `GET /api/titles/{media_type}/{tmdb_id}/posts` returns up to 30 visible posts. `POST` on that route verifies the title and creates a post from `rating`, optional `review`, and optional boolean `spoiler` (default false). `PATCH /api/posts/{id}` updates those fields. When `spoiler` is omitted, the existing flag is preserved if review text remains. `DELETE /api/posts/{id}` removes the post. Ratings are 0.5–5 in half-star increments and reviews are at most 2,000 characters. `spoiler` is saved only when the review has text; the database also rejects a spoiler mark without a review. The frontend hides a spoiler-marked review from other readers behind a "Reveal spoilers" button, while the author always sees their own text with a Spoilers label. Posts contain title snapshots and an `author` object, including `has_picture` for the Activity avatar. A user can create one whole-title review per title, in addition to the episode reviews described below.

`GET` and `POST /api/titles/tv/{tmdb_id}/seasons/{season}/episodes/{episode}/posts` use the same response and review fields for a single episode. The season can be zero for specials, and episode numbers start at one. Creation verifies the episode against TMDB and allows one review per author per episode. Episode posts include an `episode` object with `season_number`, `episode_number`, and a nullable `name`. They appear in Activity and on profiles under the regular visibility rules. The title review endpoint and title-level recommendation signals use whole-title reviews. Episode posts use the existing edit and delete endpoints.

`PUT /api/posts/{id}/upvote` adds the signed-in viewer's vote, and `DELETE` on the same route removes it. Both are idempotent and return `200` with `{ "upvote_count": 3, "viewer_upvoted": true }` reflecting the resulting visible votes. Missing, inaccessible, or non-public reviews return `404`; only the viewer's own vote can be removed. Feed items include these fields. The Everyone view exposes the toggle without reordering reviews.

`PUT /api/posts/{id}/report` records one report per signed-in viewer and visible post and returns `204`, including on retry. An inaccessible, missing, or self-authored post returns `404`. Reports are stored for administrator review and are inaccessible through the viewer API.

`GET /api/me/profile-safety` lists the signed-in viewer’s controls as `items` containing `target_id`, `kind`, `display_name`, and `handle`. `PUT /api/me/profile-safety/{target_id}/{block|mute}` enables the control and `DELETE` clears it, both returning `204`. Blocking removes follows and pending requests in both directions and hides the profiles, reviews, and inbox items between the two viewers. Unblocking lets the viewers follow again. Muting hides the other viewer’s feed posts and incoming shares while preserving follows and profile access.

## Recommendations and health

`GET /api/me/recommendations?limit=12&streaming_only=false` returns `items` and a `basis` of `genres`, `favorites`, or `popular`. The signed-in viewer gets up to 20 movie and TV summaries. Each item includes a nullable `reason` and `reason_type`. `reason_type` can be `genre`, `favorite_title`, `favorite_person`, `high_rating`, `viewing_history`, or `watchlist`. History and watchlist matches can have a reason type with no title label. `favorites` also covers recommendations based on the viewer's ratings or library.

Streaming-filtered items can include `subscription_providers`, the verified names matching the viewer’s services. Home fetches U.S. subscription names for other visible cards from `GET /api/catalog/{media_type}/{tmdb_id}/subscriptions`, which returns `{ "items": [...] }`. Availability data is provided by JustWatch via TMDB.

The API process can reuse a complete recommendation result for three minutes for the same authenticated viewer, filter mode, and limit. Successful authenticated writes invalidate that viewer’s cached picks in the process handling the write. Private responses retain `Cache-Control: private, no-store` for clients and intermediaries.

Viewing history can include a TV show set to Watching when the viewer marked at least two episodes watched in the past 30 days. The engine uses the latest qualifying mark to order that signal alongside watched and completed titles. A rating from the viewer takes precedence over their episode progress for the same show.

The database returns only the seed rows needed for ranking. Discover checks each batch of candidate IDs against the viewer's full saved-title, favorite, and review history. A rating still excludes that title after it falls out of the 20 recent ratings used for ranking.

The response derives `basis` from its returned items. A favorite, rating, or activity explanation gives `favorites`. If the explanations are all genre matches, the basis is `genres`. Results with no explanations use `popular`.

When scores tie, a direct match from a viewer's title signal takes precedence over popularity. A known audience conflict can remove that match from consideration.

When the same movie or show appears in multiple sources, Discover can fill in a missing poster, date, or synopsis using data already fetched for that title.

Recommendations exclude all library titles, favorites, and titles the viewer has rated. The engine uses up to the 20 most recently updated ratings to look for related titles to promote or demote. A rating of two stars or below also prevents the same title from serving as a positive favorite signal, regardless of when the rating was updated. When the streaming filter is off and the personalized list is short, the engine can try a second page from up to two genre searches, followed by genres found in up to two positive title signals. Weekly trending fills any remaining slots, followed by general catalog picks when needed. Trending and general catalog entries carry a null `reason` and `reason_type`. If the catalog sources are unavailable and there are no personalized picks, the endpoint returns `503 recommendations_unavailable`. Setting `streaming_only=true` restricts picks to titles TMDB reports as available by U.S. subscription on the viewer's saved services. An account without configured services receives `422 no_streaming_services`. No eligible subscription picks yields an empty result after successful lookup. If availability cannot be checked and there are no verified results, the endpoint returns `503 recommendations_unavailable`.

Discover considers one negative title per media type, preferring a recent low rating to a dropped title of the same type. It checks for eligible alternatives when demoted matches would fill otherwise open slots. The unfiltered list checks again when audience scoring leaves a candidate with a negative score. Streaming alternatives must satisfy the same subscription filter. Demoted titles stay eligible if suitable alternatives are unavailable.

If a filtered response contains some verified picks, falls short of the requested limit, and has incomplete availability checks, it also includes `availability_incomplete: true`. Discover keeps those picks visible during a retry. This field is omitted for full lists and for shorter lists backed by completed availability checks.

If Discover temporarily cannot read favorites or ratings, it returns `503 recommendations_unavailable` before looking up candidates. The viewer can retry once the activity data is available.

When the unfiltered list is still short after the first genre searches for positive title signals, Discover can try one genre it has yet to search before falling back to trending. It gives priority to a title signal whose first genre yielded no usable picks. This search uses the existing call and time budget.

The unfiltered general catalog fallback can try one additional page per media type if the earlier picks leave open slots and TMDB reports another page. A failure on the next page preserves any eligible picks already found.

In streaming mode, Discover can rank verified picks using genres from the title details already fetched for the viewer's ratings and viewing history.

If a known audience mismatch removes a title's only positive match, Discover prefers other eligible picks. The unfiltered list can look for alternatives within the remaining budget. The streaming verifier checks mismatched candidates only to fill open slots. A mismatched title can still fill a slot when alternatives are scarce.

`GET /health` returns `{"status":"ok"}` and verifies only the API process, not database, Auth, or TMDB connectivity.

## Remaining integration work

- Review these choices with the team and update both frontend and backend together if interfaces change. The frontend includes profile visibility, follow-request approval/decline and pagination, and password-confirmed account deletion.
- Feed, profile posts, saved titles, and incoming follow requests use offset pagination and return `next_offset` (or null). Offsets are simple for this MVP but concurrent inserts or deletions can shift later pages. Search, library, feed, profile reviews, and follow requests expose page navigation. Profile reviews remove overlapping IDs when appending a page; offset shifts can still skip entries until a refresh. The share inbox uses the cursor contract documented above.
- The original proposal's standalone genre endpoint, rich `/progress` summary, and direct single-post GET are pending. The current episode endpoint returns raw marks and the frontend computes the next episode.
- The streaming-service filter and recommendations use saved service mappings and U.S. data only; title details support any country TMDB reports. Review mappings and test against live TMDB/JustWatch before relying on them.
- Full hosted authentication, migrations, role permissions, deletion, failures, and cross-user behavior remain to be verified with disposable accounts. The main migration workflow applies changes on qualifying pushes to main; a separate develop workflow tests and applies migrations on qualifying pushes to develop. See [database setup](../../supabase/README.md) for target environments and safeguards.
