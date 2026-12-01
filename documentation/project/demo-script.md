# OdinStream demo

Allow four minutes. Sign in as Maya and Eli in separate browser profiles. For a local demo, run `python backend/scripts/seed_demo.py` from the repository root after starting Supabase and installing the backend requirements with Python 3.11 or newer. The script creates three confirmed local demo accounts and stores generated passwords in the ignored `.secrets/odinstream-demo.json` file. Maya has started Breaking Bad, and Eli follows Maya. Open the site before presenting to give the API time to start.

For a hosted demo, open the [development API health check](https://odinstream-api-test.onrender.com/health) before presenting. On December 1, 2026, the first health response took 28 seconds and the next took 0.22 seconds. Wait for `status: ok` before opening Home.

1. **Home.** As Maya, show **Continue watching** and **For you**. Toggle **On my services**, open a pick, and point out its U.S. subscription options. Mark the next episode of *Breaking Bad* watched and show the updated progress.
2. **Library.** Save the pick to the watchlist from its title details. Open **My Library** and switch to **Watchlist** to show the saved title. Switch to **Watching** and show where episode progress lives.
3. **Share.** As Maya, open the saved title, select **Share**, then **Send to a friend**. Select Eli Rivera and send. Switch to Eli’s browser profile, open **Activity** and the inbox, and open the received title. Show the save action on the received item.
4. **Feed.** As Eli, open the following feed and find Maya Chen’s review of *The Matrix*. Open its title to connect the review back to discovery.

If a pick is already saved from rehearsal, choose another pick or move straight to sharing the saved title. If a live catalog request fails, use **Try again**. If recommendations or streaming availability are still loading, demonstrate the saved show and feed first.
