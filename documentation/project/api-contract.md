# OdinStream API contract

**Status: working implementation contract for the local backend integration branch.** This records the interfaces currently used by Medha's backend and frontend plus the setup, privacy and progress changes on this branch. It is for team review before merging. It does not claim that this branch has been deployed or that every proposed feature has been completed.

We kept the existing frontend-compatible routes and shapes rather than renaming them solely to match the earlier proposal. Remaining gaps and deliberate tradeoffs are listed below. Supabase handles signup, confirmation, sign-in, password recovery and session refresh; the browser sends its access token to FastAPI as `Authorization: Bearer <token>`. Catalog routes are public unless noted. All other routes below require a completed account setup and a verified token; setup and account deletion are exceptions. IDs are UUIDs for app records and numeric TMDB IDs paired with `movie` or `tv`.

## Errors

Application errors return `{"error":"code", "message":"Readable message"}`. Validation errors use the same fields plus `"details": [{"field":"query.page", "message":"..."}]`. This preserves the existing frontend's use of `message`. `401` means authentication failed; `403` means access is forbidden or setup is incomplete; `404` means the resource or verified TMDB title does not exist; `409` means a conflict; `422` means invalid input; `429`, `502` and `503` can indicate upstream limits or failures. A catalog outage must not be treated as a missing title or create an unverified saved item or post. Framework HTTP errors use the same top-level fields with code `http_error`; unexpected server failures are not yet standardized.

## Catalog and search

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/api/catalog/search?query=...&page=1` | Public TMDB multi-search. `items` contains movies and TV only; `page` and `total_pages` are TMDB search pages. |
| GET | `/api/me/catalog/search?query=...&page=1` | Signed-in search filtered to titles included with the user's selected services in the US. Requires at least one saved service. |
| GET | `/api/catalog/{movie_or_tv}/{tmdb_id}?region=US` | Public title metadata, seasons, and streaming, rental, and purchase providers for one country (two-letter ISO 3166-1 code, default `US`). |
| GET | `/api/catalog/{movie_or_tv}/{tmdb_id}/availability?region=GB` | Watch options for another country without reloading the rest of the details. Reuses the cached TMDB title response. |
| GET | `/api/catalog/tv/{tmdb_id}/seasons/{season_number}` | Public episode metadata. |

The `availability` object (and the `/availability` response) contains `region`, `link` (TMDB watch-options page for that country, or null), `flatrate`, `rent`, `buy` (provider names), and `available_regions` (sorted codes TMDB has any options for). A country with no data returns empty lists; the frontend shows "Availability information is not available for this country." The country picker stores the viewer's choice in browser storage, so it also works for visitors; Discover's streaming filter and recommendations remain U.S.-only.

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

The send endpoint allows 20 requests per minute per client IP and 10 new shares per sender-recipient pair in an hour. A batch that includes an ineligible recipient or exceeds a recipient's quota fails as a unit. Public preview URLs contain the media type and TMDB ID. The share sheet and clipboard use that URL.

## Accounts and setup

| Method | Route | Behavior |
| --- | --- | --- |
| GET | `/api/me/setup` | Returns `{"setup_complete": boolean}`; available before setup. |
| PUT | `/api/me/setup` | Requires `username` and `visibility`; accepts optional `favorite_genres` and `streaming_services` arrays. Saves all in one transaction. |
| GET | `/api/me` | Returns the verified owner's `id` and `email`. |
| GET / PUT | `/api/me/preferences` | Gets or replaces `favorite_genres` and `streaming_services`, currently arrays of supported display names. |
| DELETE | `/api/me` | Accepts `{"password":"..."}`, reauthenticates and requests deletion from Supabase Auth. Returns 204 only on success. |

New users must explicitly choose public/private and a unique username before accessing signed-in app features. Usernames preserve case but are unique case-insensitively; they allow 3–30 ASCII letters, digits, dots or underscores. Incomplete profiles are private and hidden. Existing accounts keep their visibility when migrated. Account deletion is locally tested with mocked Supabase calls and still needs an end-to-end hosted test and external-data review.

## Library and episodes

`GET /api/me/saved-titles` returns `{"items":[...]}` with optional `media_type` and `status` filters. It uses `limit` (default 20, maximum 50) and `offset`, returns `next_offset` (or null), and orders by creation time, newest first. Each item contains `id`, `media_type`, `tmdb_id`, `status`, `created_at`, and `updated_at`; the frontend loads metadata separately. A metadata outage must not remove saved records.

`POST /api/me/saved-titles` accepts `media_type`, `tmdb_id`, and `status`; it verifies the title with TMDB and returns 201. `PATCH /api/me/saved-titles/{id}` changes status and returns 200. `DELETE /api/me/saved-titles/{id}` returns 204. Movies allow `watchlist`, `watched`; TV allows `watchlist`, `watching`, `completed`, `paused`, `dropped`. Any valid transition is allowed; an owner cannot access another user's entry.

| Method | Route below `/api/me/saved-titles/{id}` | Behavior |
| --- | --- | --- |
| GET | `/episodes` | Returns `items` of `{season_number, episode_number}` and `last_watched` (or null). |
| PUT / DELETE | `/seasons/{season}/episodes/{episode}` | Mark or unmark an episode, returning 204. |
| PUT / DELETE | `/seasons/{season}/episodes` | Mark or clear an entire season, returning 204. |

Adding watched marks verifies the episodes with TMDB; removing marks works without TMDB. Progress survives removing and re-adding a show and is removed with the account. The most recently marked episode is last watched; unmarking it falls back to the most recent remaining mark. Bulk-marking a season makes its final episode most recent. The frontend computes the following episode from metadata and reports when it cannot do so.

### Letterboxd library import

Both routes require a signed-in account with completed setup and accept a JSON `rows` array of 1–25 items. They share a limit of 30 requests per minute per IP. The browser reads the export ZIP or CSV files and sends only the fields below.

| Route | Request row | Response |
| --- | --- | --- |
| `POST /api/me/import/match` | `name` (1–200 characters), `year` (1870–2100), `status` (`watched` or `watchlist`) | `results` in request order. Each result contains `state` (`matched`, `review`, or `not_found`) and `candidates` with `tmdb_id`, `name`, and nullable `year`. |
| `POST /api/me/import/commit` | `media_type` (`movie`), positive `tmdb_id`, `status` (`watched` or `watchlist`) | `inserted`, `skipped`, and `unavailable` (TMDB IDs that no longer exist, included in `skipped`). |

The commit route verifies movie IDs before writing. Temporary TMDB failures leave the batch safe to retry. Existing entries keep their original status, and duplicate rows in a batch prefer `watched` for new entries. Imports save library entries with the database's normal creation time.

## Profiles, posts, and feeds

`GET /api/me/profile` and `GET /api/profiles/{id}` return a profile containing `id`, `display_name`, `handle`, `bio`, `visibility`, counts, `viewer_follows`, `viewer_requested`, and `can_view_posts`. `PATCH /api/me/profile` replaces display name, handle, and bio. `PATCH /api/me/profile/visibility` accepts `{"visibility":"public"}` or `"private"`.

`GET /api/profiles` returns suggested profiles with `limit` (default 5, maximum 20). `GET /api/profiles/{id}/posts` returns `items` and uses `limit` (default 30, maximum 50) and `offset`. Unauthorized access to private profile posts returns 403.

`PUT /api/profiles/{id}/follow` follows a public profile or requests to follow a private one; `DELETE` on the same route unfollows or cancels. Both return 204. Inspect the profile's relationship fields to see the resulting state. `GET /api/me/follow-requests` lists incoming requests with `limit` (default 20, maximum 50), `offset`, and `next_offset`; `POST /api/me/follow-requests/{requester_id}/approve` and `/decline` resolve them; `DELETE /api/me/followers/{user_id}` removes a follower. Resolution/removal returns 204. When a private profile becomes public, pending requests are approved; changing to private retains existing followers.

`GET /api/feed?scope=public|following` returns `items`, with `limit` (default 30, maximum 50) and `offset`, newest first. Private posts never appear in the public feed. `GET /api/titles/{media_type}/{tmdb_id}/posts` returns up to 30 visible posts. `POST` on that route verifies the title and creates a post from `rating`, optional `review`, and optional boolean `spoiler` (default false); `PATCH /api/posts/{id}` updates those fields (send `spoiler` again, since an omitted value clears it) and `DELETE /api/posts/{id}` removes it. Ratings are 0.5–5 in half-star increments and reviews are at most 2,000 characters. `spoiler` is saved only when the review has text; the database also rejects a spoiler mark without a review. The frontend hides a spoiler-marked review from other readers behind a "Reveal spoilers" button, while the author always sees their own text with a Spoilers label. Posts contain title snapshots and an `author` object; a user can create one post per title.

## Recommendations and health

`GET /api/me/recommendations?limit=12&streaming_only=false` returns `items` and a `basis` of `genres`, `favorites`, or `popular`. The signed-in viewer gets up to 20 movie and TV summaries. Each item includes a nullable `reason` and `reason_type`. `reason_type` can be `genre`, `favorite_title`, `favorite_person`, `high_rating`, `viewing_history`, or `watchlist`. History and watchlist matches can have a reason type with no title label. `favorites` also covers recommendations based on the viewer's ratings or library.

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

- Review these choices with the team and update both frontend and backend together if interfaces change. The frontend still needs follow-request management and account-deletion screens.
- Cursor pagination from the original proposal is not implemented. Feed, profile posts, saved titles, and incoming follow requests use offset pagination and return `next_offset` (or null). Offsets are simple for this MVP but concurrent inserts or deletions can shift later pages. The frontend currently exposes page navigation for search, library and feed; profile post and follow-request navigation still need UI work.
- The original proposal's standalone genre endpoint, rich `/progress` summary, and direct single-post GET are pending. The current episode endpoint returns raw marks and the frontend computes the next episode.
- The streaming-service filter and recommendations use saved service mappings and U.S. data only; title details support any country TMDB reports. Review mappings and test against live TMDB/JustWatch before relying on them.
- Full hosted authentication, migrations, role permissions, deletion, failures, and cross-user behavior remain to be verified with disposable accounts. The development migration workflow applies changes on qualifying merges to main.
