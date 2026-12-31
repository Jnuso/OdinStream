# Odin Stream design references

## Personal tracking redesign

See [product decisions and Figma comparisons](personal-tracking-redesign.md) for the implementation status, open questions and alternatives to revisit.

[Open the new review board in Figma](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=5-2). Review one page at a time. Desktop is on the left and mobile on the right. The titles, artwork, provider listings, scores and cast are illustrative.

| Figma page | Review focus |
| --- | --- |
| [00 Foundations](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=5-2) | Color, contrast, typography, spacing, corners and focus |
| [01 Brand options](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=5-166) | Approved original wave, navy `#111620`, Instrument Serif and Figtree. Other concepts remain on the page for reference. |
| [02 Visual directions A–E](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=6-25) | Five visual approaches from editorial to cinematic and tracking-first |
| [03 Navigation A–C](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=6-874) | Approved A uses a horizontal top bar on desktop and a bottom bar on mobile. B and C remain for reference. |
| [04 Recommendation cards A–C](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=6-1604) | Approved combination D uses B’s poster cards on Home and C’s featured pick with alternatives on Discover. Page 11 shows the final layout with eight posters per desktop row on Home. |
| [05 Home / Seven rows](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=6-2192) | Continue watching, three movie shelves and three TV shelves |
| [06 Card interactions](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=7-25) | Select a movie poster to preview it. Hover on desktop or use the three-dot menu on mobile for quick actions. |
| [07 Title flows A–B](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=8-494) | Approved flow A opens a preview first on desktop and mobile. Flow B keeps the direct route for comparison. |
| [08 Discover & Stats](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=8-1805) | Poster-led browsing, profile and weekly viewing statistics |
| [09 Global search](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=8-2911) | Approved C combines quick matches with full results. Search movies, TV shows, actors and directors. |
| [10 Components](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=4-2) | Editable local components and brand assets |
| [11 Home, Discover & Library](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=24-33) | Compact Home A, cinematic Discover B, a Library overview with full collections and a separate Statistics page |
| [12 Logging and ratings](https://www.figma.com/design/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?node-id=55-7397) | Compare A’s five stars and editable score to B’s number-first control. C covers a quick log, D explores season ratings, E covers a multi-episode log and F shows undo. Separate season scores are still a design option. |

### Interactive comparisons

On page 09, use the sample query “The” to try **Actors** and **Directors**. Open Thea Park or Theo Bell to browse their credits. **See all results** keeps the selected category. Open **Filters** to narrow titles by genre, release year or your streaming services. The Figma demo uses preset results and illustrative credits.

Try **Signal North** on page 06 or compact Home on page 11, then **The Annex** in flow A on page 07. On mobile, tap the artwork for a preview or the three dots for quick actions. On desktop, click the artwork for a preview or hover to reveal quick actions and **More details**. Close the preview to resume browsing or follow the full-page link to the movie or show. **Watchlist** and **Log watch** use reversible sample state in these demos.

To try Statistics option C on page 11, open **Statistics** from Library. The default is **This month**, from the first day of the current calendar month through today. Choose **View details** and use **+** and **−** to open or close viewing trends, rating distribution, genre breakdown and most-watched actors independently. The examples beside the summary show every section expanded. The sample comparison uses the first 23 days of each month. The date selector is a visual example.

On page 11, open **View all** from Watchlist or Favorites, **View ratings** for scores, or **Full history** for a timeline of individual watches. Use the tabs to move between collections. In Watched, switch between **Timeline** and **Collection**. Choose **Statistics** in any Library view, then **Back to Library** to return to that view. Search, filtering and sorting are visual examples.

| Flow | Desktop | Mobile |
| --- | --- | --- |
| Library overview · Start here | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=24-33&starting-point-node-id=24%3A33&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=24-179&starting-point-node-id=24%3A179&scaling=scale-down) |
| Watched · Collection and timeline | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=24-320&starting-point-node-id=24%3A320&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=24-630&starting-point-node-id=24%3A630&scaling=scale-down) |
| Compact Home A | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=25-361&starting-point-node-id=25%3A361&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=25-932&starting-point-node-id=25%3A932&scaling=scale-down) |
| Discover B to Signal North | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=25-1254&starting-point-node-id=25%3A1254&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=23%3A21&node-id=25-1507&starting-point-node-id=25%3A1507&scaling=scale-down) |
| The Annex via preview | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A94&node-id=8-494&starting-point-node-id=8%3A494&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A94&node-id=8-647&starting-point-node-id=8%3A647&scaling=scale-down) |
| The Annex directly | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A94&node-id=8-1302&starting-point-node-id=8%3A1302&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A94&node-id=8-1455&starting-point-node-id=8%3A1455&scaling=scale-down) |
| Signal North and its menu | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A93&node-id=7-25&starting-point-node-id=7%3A25&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A93&node-id=7-146&starting-point-node-id=7%3A146&scaling=scale-down) |
| Profile and Statistics | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A95&node-id=8-2371&starting-point-node-id=8%3A2371&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A95&node-id=8-2495&starting-point-node-id=8%3A2495&scaling=scale-down) |
| Search for “The” | [Try desktop](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A96&node-id=8-2911&starting-point-node-id=8%3A2911&scaling=scale-down) | [Try mobile](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A96&node-id=8-3057&starting-point-node-id=8%3A3057&scaling=scale-down) |

Use the [desktop rail toggle](https://www.figma.com/proto/gsQkdbuUQy34mEc3pmatkS/OdinStream-Design-review?page-id=3%3A90&node-id=6-1381&starting-point-node-id=6%3A1381&scaling=scale-down) to compare expanded and collapsed navigation. These are focused prototypes. Actions such as saving, rating, refreshing and typing a custom query are visual examples.

## Earlier desktop prototype

[Open the desktop prototype in Figma](https://www.figma.com/design/5XYePmMMFHpCiqM6MLm4su/Odin-Stream-%E2%80%94-Desktop-Screens--Prototype-). This is the team's selected desktop design direction. Figma is the editable source; the prototype illustrates interface ideas and interactions, not completed application functionality.

The desktop file includes Discover, movie and show details, search results, My Library and its states, Feed, Profile, New Post, and settings or confirmation dialogs. Use the individual frames to understand the intended layouts and flows.

## Earlier mobile sketches

[Open the mobile sketches in Figma](https://www.figma.com/design/ma8S3CmWx675i5hsZFCk2k). These show the five main mobile areas: Discover, My Library, Feed, Profile, and Post. The team may refine mobile and desktop layouts as implementation progresses.

## Implementation guidance

- Use the designs as the visual and interaction starting point; review changes with the team and keep related user stories and acceptance criteria current.
- Prototype text, prices, titles, provider availability, accounts, and other sample data are illustrative; use actual application and TMDB data when implementing.
- The agreed MVP supports U.S. availability only, even where a design shows a country selector. Do not infer that TMDB supplies rental or purchase prices from mockup text.
- Implement accessible keyboard navigation, labels, focus, responsive layouts, and meaningful loading, empty, and error states, even where the prototype does not show them.
- The [MVP scope and decisions](../scope-and-decisions.md) and [user stories](../user-stories.md) record behavior and open decisions. Resolve conflicts with the team instead of assuming a prototype interaction is an approved requirement.
- Keep Figma links accessible to teammates, and update this guide when the design reference or a meaningful design decision changes.
