# Odin Stream personal tracking redesign

Internal design notes · Rounds 1–6

This document preserves the design discussions and alternatives. See the [API contract](../api-contract.md) for implemented behavior and the [sample library](https://odinstreamtest.onrender.com/?demo=1#/home) to try the current build.

## Current review

[Page 12 of the design board](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=55-7397) pairs desktop and phone examples. Compare them with the [recording](https://odinstreamtest.onrender.com/tour.html) before choosing the final treatment.

- **A and B** compare five stars plus a precise number with a number-first control. The current build tries A. A half star is one point on the ten-point scale. The numeric field accepts tenths.
- **C** shows the optional details panel after a watch. The viewer can close it immediately or save a rating, note and watch date.
- **D** explores a season score. That decision remains open. The current show score uses a manual override or the mean of rated episodes. Keep the episode-only alternative below available for comparison.
- **E and F** cover selecting episodes and undoing the log. The first version accepts up to 100 distinct episodes of one season per batch, all with the same watch date. Each play is editable. Approximate dates and full-series rewatch sessions remain future work.

## Direction

Make it easy to remember what you watched and how you felt about it. Tracking comes first, followed by personalized discovery. Keep existing social features accessible in Community and defer new social work until the personal experience works well. Viewing activity, ratings and notes are private by default. Publishing a review is a separate, deliberate action.

Give movies and TV equal attention, with movies first when showing separate sections. Home opens with the shows you are watching, followed by personalized Picks. Keep Home, Discover, Library and Community as the main destinations. Include skippable onboarding with an import path or quick ratings, plus optional taste and streaming preferences.

## Library

Use Watchlist, Watched, Ratings and Favorites. The final name for Watched is open. Give people actions such as logging a watch and removing a show from Up next. Avoid asking them to manage a status dropdown.

| Surface | First design to try |
| --- | --- |
| Watchlist | Newest additions first, with search, filters and sorting. Allow previously watched titles. Remove a title once viewing starts again. |
| Watched | One destination with Collection and Timeline views. Mix movies and TV with All, Movies and TV shows filters above the results. |
| Timeline | Show each movie watch and each episode watch individually, including repeats. Start with separate rows even during a binge. |
| Ratings | Browse, search, filter, sort, edit, see previous ratings and find unrated watches. Keep detailed analytics in Statistics. |
| Favorites | Keep favorites independent of numerical ratings. |
| Up next | Order by last watch, most recent first. View all opens the full page of active shows. |

**Open question for Collection.** Try a card per movie or individual episode. Put the show name and episode number on every episode card. Offer one way to see the parent show without requiring a trip through a season page. Compare with one card per show. Decide whether repeated plays share a card with a count. Timeline always preserves the separate plays.

### Dates and history

- Use the supplied watch date for ordering, including approximate dates at the precision the viewer knows. Keep a year-only entry labeled with the year.
- When the watch date is unknown, place the entry at the top when logged. Show “Added today · Watch date unknown” or the equivalent later date. Keep the log timestamp separate so adding an old movie today does not inflate today's viewing statistics.
- Let people select multiple episodes or movies and log them in one action. Keep individual records editable. Grouping rows visually is a separate experiment.
- Support undo immediately after logging, individual corrections and removal, and confirmation for bulk deletion. Removing one play preserves all other plays.

## Watching and rewatching

- Save the watch in one click. Offer a dismissible rating and private note afterward. Closing the prompt keeps the watch. Allow general notes and notes per viewing, with plain text and a spoiler option.
- For television, log only the episode selected. Suggest the episode following the most recently watched one, even when earlier episodes are missing. Provide explicit bulk options for a season, series or selected episodes.
- Consider a show complete when all released regular episodes have been watched. Exclude specials. An announcement alone changes nothing. A newly released regular episode brings the show back to Up next.
- A manually removed show stays hidden, including when new episodes release, until the viewer deliberately watches another episode. Keep its history and progress.
- Replaying a single episode adds a play without starting a series rewatch. Starting a rewatch explicitly gives it separate progress and preserves earlier plays, ratings and notes. Start at the beginning by default. Test keeping alternate starting points and pause or resume controls out of the primary flow.
- Movies are watched or unwatched. Defer partial playback and recording where something was watched.

## Ratings

Use a common 1–10 scale with decimal input. Let viewers decide what numbers mean. Omit descriptive labels and separate like or dislike buttons. Keep “Not interested” distinct from a poor rating or removing a title from a list.

### First version to test

| What was watched | Optional prompt | Personal score |
| --- | --- | --- |
| Movie | After logging | Direct movie rating |
| Episode | After logging | Direct episode rating |
| Season | At season completion, in the same panel as the episode | Direct season rating if supplied, otherwise episode average for that season |
| Show | Rate from the show page | Direct show rating if supplied, otherwise episode average across the show |

Label calculated averages and include the number of rated episodes. Count each rated episode once using its most recent score. Exclude unrated episodes. Leave the result unrated if there are no scores. Do not count season scores again in the show average.

For example, episode scores of 8, 9 and 10 give an average of 9.0. A direct show rating of 7.5 becomes the viewer's show rating. The episode average remains available separately.

Rating an unseen movie or individual episode adds one watch with an unknown date. Ask before marking a whole season or show watched. Editing a rating does not create a play. A new rating on a rewatch becomes current while preserving the prior viewing's rating. An unrated rewatch leaves the current rating intact.

### Alternative if ratings feel like too much work

**Try episode ratings only for TV.** Remove the season prompt and the direct show and season rating controls. Derive both scores solely from rated episodes. Keep movie ratings unchanged. Test this if people find finale prompts repetitive or struggle to explain which score represents their opinion. Preserve existing manual ratings when comparing designs.

## Figma comparisons for the design round

Use the same titles and activity in each variant so the differences are easy to judge. These are design questions for future screens.

| Comparison | What to put on screen | What to check |
| --- | --- | --- |
| Rating input | Start with five partially filled stars and an editable score out of 10. Compare with a number-first layout and smaller stars. Show 8.3/10 and an unrated state. | Can someone enter 8.3, recognize that four stars means 8/10 and correct a tap on mobile? |
| Finale | Episode and optional season scores in one panel, then the show page with an explicit rating and a calculated average. | Can someone close the panel immediately and tell what was saved? |
| Collection | Mixed grid with filters first. Compare separate tabs and separate movie and TV sections. Show the same history as episode cards and as show cards. | Can someone find one specific episode and still browse movies after a long binge? |
| Binge screen A | Individual rows for six episodes watched in one evening. Include a movie and a repeated episode. | Can someone see the order and edit one watch quickly? |
| Binge screen B | Same activity with consecutive episodes grouped by show and day. Show collapsed and expanded states. | Does grouping help scanning while keeping individual plays, dates and notes accessible? |
| Bulk logging | Select several episodes, apply a shared or approximate date, save and see the resulting individual entries. | Is it clear what gets logged and how to undo it? |
| Home and Up next | Compare the existing top row above Picks with an alternate layout. Include View all, a returning show and a manually hidden show. | Is the next episode easy to log without burying recommendations? |

Also cover title details, search, onboarding, Watchlist, Ratings and rewatch flows. Compare the existing theme and icon with alternatives before changing the brand.

## Round 5A — Picks for tonight

Help someone choose a movie or show they will enjoy tonight, alone or with friends. The previous experience surfaced too many familiar hits, unrelated suggestions and repeated titles. A group viewing occasion does not require friends to have accounts or share their histories.

### What should influence Picks

| Evidence | Agreed direction |
| --- | --- |
| Direct rating | Use the same scale for everyone initially. Explicit opinions outweigh watch counts. A poor rating wins even after the viewer finished a long series. |
| 6/10 | Give the genre a small positive signal. This score alone should never drive a row of close matches or a claim that the viewer loved that title. |
| No rating | Sustained viewing suggests interest. Rewatches strengthen that signal with diminishing returns. Limit the influence of any one long series. |
| Watchlist | Adding a title suggests curiosity. Removing a title from Watchlist or Up next carries no negative taste signal. |
| Movies and TV | Favor the same medium while allowing relevant crossover. Consider themes, tone, pacing, people and other characteristics beyond genre when supported by reliable data. |
| Time | Blend long-term taste with recent interests. An older watch entered today is weak evidence of current taste. |
| Popularity | Avoid a blanket advantage for famous titles. Give less familiar titles room in the main results and in a separate Hidden Gems section. |

Try an approximate mix of **65% strong matches, 25% related interests and 10% experiments** across a run of recommendations. Treat these as starting proportions to evaluate. Keep the main discovery results for unseen titles. Use separate areas for Watchlist suggestions, Up next and rewatches. Keep manually hidden shows out of Up next until the viewer resumes them.

### What the viewer can do

- **Why this?** Offer a brief reason on a card. In an opened title, put the synopsis first, the personalized explanation below it and Cast & crew after that. Only cite ratings, people or shared traits that actually influenced the recommendation. Keep the explanation private unless the viewer chooses to show it.
- **Predicted rating.** Aim for a predicted personal score out of 10 beside the explanation. Label it clearly, keep it distinct from the viewer's actual score and omit it until prediction accuracy has been tested against withheld ratings.
- **Not interested.** Hide that title immediately. Additional feedback is optional. Only generalize to a genre when explicitly requested. Route “Already watched” to logging and treat “Not right now” as temporary.
- **Refresh picks.** Replace the whole visible batch in place. Earlier suggestions can return by chance. Refreshing has no effect on personal preferences. Keep the current filters and Up next intact.

### Review before implementation

Open the [editable Figma draft](https://www.figma.com/design/4Ege7fqvtCNgAj622fjSpF/OdinStream-Picks?node-id=4-8), [desktop prototype](https://www.figma.com/proto/4Ege7fqvtCNgAj622fjSpF/OdinStream-Picks?page-id=0%3A1&node-id=4-8&starting-point-node-id=4%3A8&scaling=scale-down) or [mobile prototype](https://www.figma.com/proto/4Ege7fqvtCNgAj622fjSpF/OdinStream-Picks?page-id=0%3A1&node-id=4-106&starting-point-node-id=4%3A106&scaling=scale-down). Select a movie card to open “Why this?” and close it to return to Picks. Refresh, Watchlist and feedback controls show placement only.

Compare the reason on a card with its expanded view. Check whether someone can choose quickly, understand why a less obvious title appeared and browse with friends without exposing private notes. Sample scores and viewing histories in designs are illustrative.

## Round 5B — How Picks should work

### Refresh and repeats

Give the viewer one Refresh picks button. Skip the previous-batch controls and per-card refresh for the first version. No fixed cooldown for ordinary impressions or skipped batches. A deliberate “Not interested” or “Not right now” still takes precedence.

**Proposed first experiment.** Rank a larger pool than the screen needs. Give stronger matches a better chance of being selected while preserving room for related interests and experiments. Use a fresh random seed on each deliberate refresh and draw without duplicates within the batch. Keep the current selection stable when returning from a detail page.

For example, the viewer sees A, B, C, then D, E, F, then B, G, H. B returned because it was still a good match. To make Refresh feel useful, try excluding only the currently visible batch when enough alternatives exist. If the pool is small, use the remaining eligible titles first and allow some overlap. Never relax a streaming filter or explicit exclusion just to fill the row. If there are no alternatives, explain that instead of pretending a reorder is a new batch.

The [current endpoint](../../../backend/app/recommendations.py) caches completed results, and [candidate ordering](../../../backend/app/recommendation_signals.py) starts from a sorted list. Consider caching the eligible ranked pool and sampling from it so Refresh can change the titles without rerunning every lookup. With identical pool, weights, exclusions and seed, the evaluation tool should reproduce the selection.

### Ranking and filters

- Combine content similarity, collaborative filtering where sufficient data exists, and personal viewing and rating signals. Keep direct show ratings authoritative. Fall back to the episode average when available, then viewing behavior. Defer separate modeling of individual seasons.
- Retain the existing [On my services button](../../../frontend/src/components/ServicesFilter.tsx). When enabled, limit picks to the viewer's selected services. Preserve this choice across refreshes.
- Working interpretation of the filter discussion pending design review — start with the services button, add traditional genre and runtime filters once automatic Picks work well, and defer mood filters.

### Internal evaluation

Build a private comparison tool to test algorithm versions against the same viewing histories, held-out ratings and set of random seeds. Keep future activity and the held-out outcomes out of the inputs. Compare predicted rating errors, highly rated titles near the top, variety, lesser-known discoveries, repeat frequency across refreshes and the share of recommendations people actually watch. Test broad and restricted service selections separately. Use these results to decide whether predicted scores are accurate enough to display.

## Round 6 — Interface design review

Use a new Figma file for this iteration. Keep the initial Picks prototype as a reference. Pair each desktop screen with its mobile counterpart so reviewers can compare the same task and titles at both sizes. Review the pages one at a time. Approved choices carry forward into the remaining comparisons.

### Foundations

**Approved background · Option B.** Use the darker navy `#111620` as the default canvas on desktop and mobile. Accent colors remain open for review.

**Approved typography · Option A.** Use Instrument Serif for prominent page headings and movie or show titles on detail pages. Use Figtree Bold for smaller section headings and Figtree for body text, navigation, controls and metadata.

**Approved logo · Option A.** Keep the original wave unchanged, including its use as the O in the OdinStream wordmark. Pair it with the approved navy background on desktop and mobile. OdinStream takes its name from the Russian word *один* (“one”) and brings many streaming services together in one place. The other logo concepts are archived for reference.

Show the original wave at navigation and app-icon sizes, type samples and the palette in context. Show how the background, surfaces and text separate from each other, where an accent directs attention and how text stays legible over bright and dark artwork. Document spacing, corner radii, focus states and repeated controls using actual cards and buttons.

### Visual direction decisions

**Approved for Home · A, Refined OdinStream.** Keep the seven-row layout. Make desktop cards smaller so viewers can scan several rows at once. Check that titles, scores and quick actions stay legible at the smaller size.

**Approved for Discover · B, Cinematic.** Use large, atmospheric artwork to introduce titles as viewers browse. Keep the approved navy background, wave logo and typography across both destinations.

**Approved recommendation cards · Page 04, Option D.** Combine B on Home with C on Discover. Home uses compact posters, with eight per desktop recommendation row as shown on page 11. Discover leads with a cinematic featured recommendation followed by alternatives. These card layouts complement the page 02 visual directions of A for Home and B for Discover.

**Approved card interactions · Page 06, Option B.** On desktop, hovering over a poster or focusing it with the keyboard reveals two small actions over the artwork, Watchlist and Log Watch. On mobile, use a separate three-dot menu for quick actions.

**Approved desktop title flow · Page 07, Option A.** Clicking a movie or show poster or selecting More details opens the expanded card preview. Close returns the viewer to the same browsing position and set of Picks. Select Full page in the preview to open the dedicated title page.

**Approved mobile title flow · Page 07, Option A.** Tapping a movie or show poster opens the quick preview first. Dismissing the preview restores the same browsing position and set of Picks. A separate Full page link opens the dedicated title page.

**Approved global search · Page 09, Option C.** Offer search from anywhere through a visible desktop field and a mobile search entry. On both devices, search movies, TV shows, actors and directors. Show top matches in a quick search overlay. Selecting See all results carries the query into a dedicated results page for browsing and advanced filters. Defer the keyboard shortcut.

**Approved for Library · Hybrid of A and B.** Use both layouts on desktop and mobile.

- **Library A** is the landing page with shelves and recent activity.
- **Library B** supplies the filterable collection layout for View all and full viewing history. Keep tabs for Watchlist, Watched, Ratings and Favorites. View all opens the corresponding collection.

**Approved for Statistics · Option C.** Open a separate Statistics page from the Library header and provide a clear route back to Library. On desktop and mobile, show a simple summary first. Let viewers expand the detailed analytics to explore viewing trends, rating distributions, genres and their most-watched actors.

**Approved Statistics default · Option B, This month.** On desktop and mobile, open Statistics with the current calendar month selected.

**Approved desktop navigation · Option A.** Use a horizontal top bar on desktop. Keep the existing bottom navigation bar on mobile.

### Comparisons

| Page | Variants to show | Starting preference or decision to test |
| --- | --- | --- |
| Visual directions · Page 02 | A · Refined OdinStream, B · Cinematic, C · Letterboxd-inspired poster grid, D · Trakt-inspired tracking dashboard, E · Apple TV-inspired spacious layouts | Home uses A and Discover uses B. Retain cinematic backdrops when a viewer opens a title. |
| Navigation | A · Horizontal, B · Sidebar, C · Collapsible sidebar | A is approved for desktop. Mobile retains the bottom bar. |
| Recommendation cards · Page 04 | A · Three wide cards, B · Poster row, C · Featured pick and alternatives, D · B and C by destination | D is approved. Home uses B with eight compact posters per desktop row on page 11. Discover uses C with a cinematic featured pick followed by alternatives. |
| Home | One Up next row, three movie rows, then three TV show rows | Keep all seven rows on the same page. Check how quickly someone can log an episode and reach the first TV picks. |
| Card interactions · Page 06 | Resting, desktop hover or focus, expanded preview and mobile quick-action menu | B is approved. Show Watchlist and Log Watch over the poster on desktop. Both the poster artwork and More details open the preview. Keep the title, year and score easy to scan, distinguish predictions from personal ratings and keep “Why this?” accessible on touch screens. |
| Opening a title · Page 07 | A · Preview first, B · Direct to the full page | A is approved for desktop and mobile. Clicking or tapping a poster opens a preview. Dismiss it to resume browsing or select Full page to open the dedicated movie or show page. |
| Search · Page 09 | Quick search overlay and dedicated results page | C is approved on desktop and mobile. Show top matches for movies, TV shows, actors and directors. See all results opens the full results page with advanced filters. |

### Review method

Start with the foundations. Ask one specific question about the page under review, record the answer and carry it forward before moving to the next comparison. For example, when reviewing the title flows, ask where someone would tap to reach the episode list and what they expect Back to do.

## After the initial release

- **AI enrichment.** Revisit model-generated descriptions of tone, pacing and themes after evaluating the hybrid approach using available data.
- **Group recommendations.** Revisit Movie Night with social features. Combine consenting participants' preferences, watched titles and streaming availability to find a choice everyone can enjoy. The initial experience uses one person's Picks even when friends are present.

**Find Something Similar** is a follow-up once tracking and automatic Picks work well. Let a viewer choose one or more movies or shows as inspiration, select movies, TV or both, and optionally narrow by genre, year, runtime and services. Generate suggestions for that occasion. This is separate from refreshing the regular Picks.

Revisit custom lists, optional ranked Top 10 movies and shows, rating descriptions, theater logging, partial movie progress and social sharing later. Keep the original [design references](README.md) available for comparison.
