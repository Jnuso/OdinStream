# OdinStream demo

Allow four minutes. Sign in as Maya and Eli in separate browser profiles. For a local demo, run `python backend/scripts/seed_demo.py` from the repository root after starting Supabase and installing the [backend requirements](../../backend/README.md#local-setup) with Python 3.11 or newer. Use the Python environment where those requirements are installed. The script creates three confirmed local demo accounts and stores generated passwords in the ignored `.secrets/odinstream-demo.json` file. Maya has started Breaking Bad, and Maya and Eli follow each other so they can exchange titles. Open the site before presenting to give the API time to start.

For a hosted demo, open the [development API health check](https://odinstream-api-test.onrender.com/health) before presenting. On December 1, 2026, the first health response took 28 seconds and the next took 0.22 seconds. Wait for `status: ok` before opening Home.

1. **Home.** As Maya, show **Up next** and **Picks**. Toggle **On my services**, open a pick, and point out its U.S. subscription options. Return to Home, select **Mark next episode watched** on *Breaking Bad*, and show the updated progress.
2. **Library.** Save the pick to the watchlist from its title details. Open **My Library** and switch to **Watchlist** to show the saved title. Switch to **Watching** and show where episode progress lives.
3. **Share.** As Maya, open the saved title and select **Send in Messages**. Select Eli Rivera and send. Switch to Eli’s browser profile, open **Community > Messages**, and open the received title in the chat. Show the save action on the title page. **Copy link** and **Text a friend** are separate sharing options; the device-dependent **Share** button is not required for this path.
4. **Activity.** As Eli, select **Activity > Following** and find Maya Chen’s review of *The Matrix*. Open its title to connect the review back to discovery.

If a pick is already saved from rehearsal, choose another pick or move straight to sharing the saved title. If a live catalog request fails, use **Try again**. If recommendations or streaming availability are still loading, demonstrate the saved show and feed first.

## Rehearsal

- **Before the demo.** Verify both disposable accounts can sign in. Confirm that Maya and Eli follow each other, that Maya has episode progress and a published review, and that Eli can open the Inbox. Warm the hosted API and open each signed-in browser profile before starting the timer.
- **Presentation handoffs.** Have one presenter introduce the problem and show discovery, one explain authentication and persistence while showing the Library, and one show sharing and the following feed. Confirm the presenters and timing with the team.
- **Backup.** Keep the seeded local stack ready. If live recommendations are slow, use a known saved title. For an unavailable share or feed, use a previously verified screenshot or recording with disposable account data.
- **After rehearsal.** Remove only the temporary watchlist additions and shares created during the run. Note the tested revision and any failures before the next rehearsal.
