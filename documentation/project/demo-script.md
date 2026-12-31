# OdinStream walkthrough

[Try the sample library](https://odinstreamtest.onrender.com/?demo=1#/home) · [Play the tour with a transcript](https://odinstreamtest.onrender.com/tour.html) · [Direct MP4](https://odinstreamtest.onrender.com/walkthrough.mp4)

## Personal tracking in 74 seconds

Start in a new tab or choose **Demo → Reset sample data**. This resets only the demo in this tab. The sample library uses fictional titles and streaming availability. A connected account uses the live catalog and saves data in PostgreSQL.

| Time | Action | What to look for |
| --- | --- | --- |
| 0:00 | Open *Signal North* on Home. | The synopsis comes first. **Why this?** points to a high rating for *Atlas*. Cast and availability follow. |
| 0:12 | Choose **Log watch**. Pick four stars, change 8 to 8.3, add a private note and save. | The watch is already logged when the panel opens. A score and note are optional. |
| 0:26 | Mark *The Annex* S1 E6 watched, then choose **Done**. | Continue watching advances to episode 7. No rating is required. |
| 0:36 | Open **Library**. Select *Signal North* from Recently watched, choose **Log rewatch**, then **Undo watch**. | The episode and movie each have an entry. Undo keeps the original movie score and note. |
| 0:51 | Open **Statistics** from Library. | The recording shows three movies, eleven episodes and fourteen hours. Totals depend on the selected period and current date. |
| 0:57 | Return Home, enable **On my services**, choose **Refresh**, then open **Discover**. | Picks rotate and the filter stays on. |

For a longer demo, search for an actor or director and open their credits. On a show page, try selecting several episodes from one season and undoing the batch. Each episode has its own history entry. A rewatch can have a different score.

The [sample catalog](../../frontend/src/demo/catalog.ts) uses fictional examples from the design review and additional original poster art created with an image generator. The tour and screenshots use these sample screens. They do not contain real viewer histories or claims about which services carry real titles.

## Optional team demo with local accounts

Allow four minutes. Sign in as Maya and Eli in separate browser profiles. For a local demo, run `python backend/scripts/seed_demo.py` from the repository root after starting Supabase and installing the [backend requirements](../../backend/README.md#local-setup) with Python 3.12. Use the Python environment where those requirements are installed. The script creates three confirmed local demo accounts and stores generated passwords in the ignored `.secrets/odinstream-demo.json` file. Maya has started Breaking Bad, and Maya and Eli follow each other so they can exchange titles. Open the site before presenting to give the API time to start.

For a hosted demo, open the [development API health check](https://odinstream-api-test.onrender.com/health) before presenting. On December 1, 2026, the first health response took 28 seconds and the next took 0.22 seconds. Wait for `status: ok` before opening Home.

1. **Home.** As Maya, show **Continue watching** and the movie and TV shelves. Toggle **On my services**, open a pick, and point out its U.S. subscription options. Return to Home, select **Mark watched** on *Breaking Bad*, and show the updated progress.
2. **Library.** Save the pick to the watchlist from its title details. Open **Library** and show the title in **Watchlist**. Choose **Full history** to show the individual episode.
3. **Share.** As Maya, open the saved title and select **Send in Messages**. Select Eli Rivera and send. Switch to Eli’s browser profile, open **Community > Messages**, and open the received title in the chat. Show the save action on the title page. **Copy link** and **Text a friend** are separate sharing options; the device-dependent **Share** button is not required for this path.
4. **Activity.** As Eli, select **Activity > Following** and find Maya Chen’s review of *The Matrix*. Open its title to connect the review back to discovery.

If a pick is already saved from rehearsal, choose another pick or move straight to sharing the saved title. If a live catalog request fails, use **Try again**. If recommendations or streaming availability are still loading, demonstrate the saved show and feed first.

### Team rehearsal

- **Before the demo.** Verify both disposable accounts can sign in. Confirm that Maya and Eli follow each other, that Maya has episode progress and a published review, and that Eli can open the Inbox. Warm the hosted API and open each signed-in browser profile before starting the timer.
- **Presentation handoffs.** Have one presenter introduce the problem and show discovery, one explain authentication and persistence while showing the Library, and one show sharing and the following feed. Confirm the presenters and timing with the team.
- **Backup.** Keep the seeded local stack ready. If live recommendations are slow, use a known saved title. For an unavailable share or feed, use a previously verified screenshot or recording with disposable account data.
- **After rehearsal.** Remove only the temporary watchlist additions and shares created during the run. Note the tested revision and any failures before the next rehearsal.
