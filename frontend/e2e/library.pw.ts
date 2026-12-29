import { expect, test, type Page } from "@playwright/test";

const movie = {
  id: 603, media_type: "movie", name: "The Matrix", poster_path: null, genres: [], seasons: [],
  availability: { flatrate: [], rent: [], buy: [], link: null },
};
const user = {
  id: "11111111-1111-4111-8111-111111111111", email: "viewer@example.invalid",
  aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {},
};
const accessToken = [
  Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
  "fixture-signature",
].join(".");

async function signIn(page: Page) {
  await page.goto("/#/account");
  await page.getByLabel("Email", { exact: true }).fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.locator("form.account-form").getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/#\/home$/);
}

test("imports Letterboxd CSVs and shows saved films in the library after reload", async ({ page }) => {
  // Match candidates use invented paths. Keep this check independent of TMDB.
  await page.route("https://image.tmdb.org/**", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><rect width="100%" height="100%" fill="#234567"/></svg>',
  }));
  const amelie = { tmdb_id: 194, name: "Amélie", year: 2001 };
  const hobbit = {
    tmdb_id: 49051, name: "The Hobbit: An Unexpected Journey", year: 2012,
    poster_path: "/hobbit.jpg", overview: "Bilbo joins a company of dwarves on a quest.",
  };
  const otherHobbit = {
    ...hobbit, tmdb_id: 999, poster_path: "/other-hobbit.jpg", overview: "A documentary about the making of the film.",
  };
  const header = "Date,Name,Year,Letterboxd URI\n";
  const watchedRow = "2026-01-02,Amélie,2001,https://letterboxd.com/film/amelie/\n";
  const expectedEntries = [
    { tmdb_id: amelie.tmdb_id, media_type: "movie", status: "watched" },
    { tmdb_id: hobbit.tmdb_id, media_type: "movie", status: "watchlist" },
  ];
  let savedEntries: typeof expectedEntries = [];
  let finishMatching!: () => void;
  const matchingGate = new Promise<void>(resolve => { finishMatching = resolve; });

  await page.route("**/auth/v1/**", route => route.fulfill({ json: {
    access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
  } }));
  await page.route("**/api/**", async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/me/setup") return route.fulfill({ json: { setup_complete: true } });
    if (pathname === "/api/me/profile") return route.fulfill({ json: { id: user.id, display_name: "Fixture Viewer" } });
    if (pathname === "/api/me/import/match") {
      expect(request.method()).toBe("POST");
      expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
      expect(request.postDataJSON()).toEqual({ rows: [
        { name: "Amélie", year: 2001, status: "watched" },
        { name: "The Hobbit: An Unexpected Journey", year: 2012, status: "watchlist" },
        { name: "Unmatched fixture, with a comma", year: 1999, status: "watchlist" },
      ] });
      await matchingGate;
      return route.fulfill({ json: { results: [
        { state: "matched", candidates: [amelie] },
        { state: "review", candidates: [otherHobbit, hobbit] },
        { state: "not_found", candidates: [] },
      ] } });
    }
    if (pathname === "/api/me/import/commit") {
      expect(request.method()).toBe("POST");
      expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
      const { rows } = request.postDataJSON() as { rows: typeof expectedEntries };
      expect(rows).toEqual(expectedEntries);
      savedEntries = rows;
      return route.fulfill({ json: { inserted: rows.length, skipped: 0, unavailable: [] } });
    }
    if (pathname === "/api/me/collection") {
      const items = savedEntries.map(entry => ({ ...entry, id: entry.tmdb_id, entry_id: String(entry.tmdb_id),
        name: entry.tmdb_id === amelie.tmdb_id ? amelie.name : hobbit.name,
        plays: entry.status === "watched" ? 1 : 0, queued_at: entry.status === "watchlist" ? "2026-01-03" : null }));
      return route.fulfill({ json: { items, next_offset: null } });
    }
    const title = [amelie, hobbit].find(({ tmdb_id }) => pathname === `/api/catalog/movie/${tmdb_id}`);
    if (title) return route.fulfill({ json: { ...movie, id: title.tmdb_id, name: title.name } });
    return route.fulfill({ json: { items: [], unseen_count: 0 } });
  });

  await signIn(page);
  await page.goto("/#/library");
  await page.getByRole("button", { name: "Import library" }).click();
  const dialog = page.getByRole("dialog", { name: "Import your library" });
  await dialog.getByLabel("Letterboxd export").setInputFiles([
    { name: "watched.csv", mimeType: "text/csv", buffer: Buffer.from(header + watchedRow) },
    { name: "watchlist.csv", mimeType: "text/csv", buffer: Buffer.from(header + watchedRow +
      "2026-01-03,The Hobbit: An Unexpected Journey,2012,https://letterboxd.com/film/the-hobbit-an-unexpected-journey/\n" +
      '2026-01-04,"Unmatched fixture, with a comma",1999,\n') },
  ]);
  await dialog.getByRole("button", { name: "Find matches" }).click();
  const results = dialog.getByRole("list", { name: "Match results" });
  const all = results.getByRole("button", { name: "All (3)" });
  const preview = dialog.getByRole("list", { name: "Import preview" });
  const filmStatus = preview.getByRole("combobox", { name: "Status for Amélie" });
  try {
    await expect(all).toHaveAttribute("aria-pressed", "true");
    await expect(preview.getByText("Looking for matches…")).toHaveCount(3);
    await expect(dialog.getByRole("button", { name: /^Import \d/ })).toHaveCount(0);
    await filmStatus.selectOption("watchlist");
    await results.getByRole("button", { name: "0 need review" }).click();
    await expect(preview).toHaveCount(0);
  } finally {
    finishMatching();
  }

  await expect(results.getByText("1 matched", { exact: true })).toBeVisible();
  const needsReview = results.getByRole("button", { name: "1 need review" });
  await expect(needsReview).toHaveAttribute("aria-pressed", "true");
  await results.getByRole("button", { name: "1 not found" }).click();
  await expect(preview.getByRole("listitem")).toHaveCount(1);
  await expect(preview.getByText("Unmatched fixture, with a comma", { exact: true })).toBeVisible();
  await needsReview.click();
  await expect(preview.locator(":scope > li")).toHaveCount(1);
  expect(savedEntries).toHaveLength(0);

  const choices = dialog.getByRole("group", { name: `Match for ${hobbit.name}` });
  for (const candidate of [otherHobbit, hobbit]) {
    await expect(choices.getByText(candidate.overview)).toBeVisible();
    await expect(choices.locator(`img[src$="${candidate.poster_path}"]`)).toBeVisible();
  }
  const correctMatch = choices.getByRole("radio", { name: new RegExp(`TMDB ${hobbit.tmdb_id}$`) });
  await correctMatch.click();
  await expect(results.getByRole("button", { name: "0 need review" })).toHaveAttribute("aria-pressed", "true");
  await all.click();
  await expect(preview.locator(":scope > li")).toHaveCount(3);
  await expect(correctMatch).toBeChecked();
  await expect(filmStatus).toHaveValue("watchlist");
  await filmStatus.selectOption("watched");
  await dialog.getByRole("button", { name: "Import 2 films" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Films added: 2. Already in your library: 0. Films skipped: 1.");
  await dialog.getByRole("button", { name: "View library" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("link", { name: "Recently watched" }).click();
  await expect(page.getByRole("link", { name: `Preview ${amelie.name}`, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: `Preview ${amelie.name}`, exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Watchlist", exact: true }).click();
  await expect(page.getByRole("link", { name: `Preview ${hobbit.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: `Preview ${amelie.name}`, exact: true })).toHaveCount(0);
});

test("keeps the page position when opening and closing a settings section", async ({ page }) => {
  await page.route("**/auth/v1/**", route => route.fulfill({ json: {
    access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
  } }));
  await page.route("**/api/**", route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/me/setup") return route.fulfill({ json: { setup_complete: true } });
    if (pathname === "/api/me/profile") return route.fulfill({ json: {
      id: user.id, display_name: "Fixture Viewer", handle: "viewer", bio: "", visibility: "public",
      post_count: 0, follower_count: 0, following_count: 0,
    } });
    return route.fulfill({ json: { items: [], unseen_count: 0 } });
  });
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 320 });
  await signIn(page);
  await page.goto("/#/profile/me/settings");

  const data = page.getByText("Data", { exact: true });
  await data.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => window.scrollY);
  expect(position).toBeGreaterThan(0);
  await data.click();
  await expect(page).toHaveURL(/#\/profile\/me\/settings\/data$/);
  await expect(page.getByRole("button", { name: "Import library" })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(position);

  await data.press("Enter");
  await expect(page).toHaveURL(/#\/profile\/me\/settings$/);
  await expect(page.getByRole("button", { name: "Import library" })).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(position);
});

test("enlarges another member's profile photo and returns focus on close", async ({ page }) => {
  const profileId = "22222222-2222-4222-8222-222222222222";
  let jpeg = "";
  await page.route("**/auth/v1/**", route => route.fulfill({ json: {
    access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
  } }));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me/setup") return route.fulfill({ json: { setup_complete: true } });
    if (path === "/api/me/profile") return route.fulfill({ json: { id: user.id, display_name: "Fixture Viewer" } });
    if (path === `/api/profiles/${profileId}`) return route.fulfill({ json: {
      id: profileId, display_name: "Maya", handle: "maya", bio: "", visibility: "private", has_picture: true, can_view_posts: false,
    } });
    if (path === `/api/profiles/${profileId}/picture`) return route.fulfill({ json: { jpeg } });
    return route.fulfill({ json: { items: [], unseen_count: 0 } });
  });

  await signIn(page);
  jpeg = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  await page.goto(`/#/profile/${profileId}`);
  const trigger = page.getByRole("button", { name: "Enlarge profile photo for Maya" });
  await expect(trigger).toBeVisible();
  const thumbnailWidth = (await trigger.boundingBox())!.width;
  await trigger.click();
  const preview = page.getByRole("dialog", { name: "profile photo for Maya" });
  const photo = preview.getByRole("img", { name: "profile photo for Maya" });
  await expect.poll(() => photo.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(192);
  expect((await photo.boundingBox())!.width).toBeGreaterThan(thumbnailWidth);
  await preview.getByRole("button", { name: "Close profile photo for Maya" }).click();
  await expect(preview).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("finds users from the top search bar and opens their profile", async ({ page }) => {
  const maya = { id: "33333333-3333-4333-8333-333333333333", display_name: "Maya Chen", handle: "odin.demo.maya", bio: "",
    visibility: "public", post_count: 2, follower_count: 1, following_count: 1, viewer_follows: true, can_view_posts: true };
  await page.route("**/auth/v1/**", route => route.fulfill({ json: {
    access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
  } }));
  await page.route("**/api/**", route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === "/api/me/setup") return route.fulfill({ json: { setup_complete: true } });
    if (pathname === "/api/me/profile") return route.fulfill({ json: { id: user.id, display_name: "Fixture Viewer" } });
    if (pathname === "/api/profiles" && searchParams.get("q") === "maya") return route.fulfill({ json: { items: [maya] } });
    if (pathname === `/api/profiles/${maya.id}`) return route.fulfill({ json: maya });
    if (pathname === "/api/catalog/search") return route.fulfill({ json: { items: [movie], page: 1, total_pages: 1 } });
    return route.fulfill({ json: { items: [], unseen_count: 0, page: 1, total_pages: 1 } });
  });

  await signIn(page);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const quick = page.getByRole("dialog", { name: "Quick search" });
  await quick.getByRole("searchbox").fill("maya");
  await quick.getByRole("button", { name: /See all results/ }).click();
  await expect(page.getByRole("link", { name: "Preview The Matrix" })).toBeVisible();
  await page.getByRole("link", { name: /Search OdinStream users/ }).click();
  await expect(page).toHaveURL(/#\/search\?q=maya&type=user$/);
  const users = page.getByRole("region", { name: "Users" });
  await expect(users.getByRole("link", { name: /Maya Chen/ })).toContainText("@odin.demo.maya · Following");
  await page.screenshot({ path: test.info().outputPath("user-search.png") });
  await expect(page.getByText("The Matrix")).toHaveCount(0);
  await users.getByRole("link", { name: /Maya Chen/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/profile/${maya.id}$`));
  await expect(page.getByRole("heading", { name: "Maya Chen" })).toBeVisible();
});

for (const saveFailure of [null, 429, 503]) {
  test(`saves a movie and reloads the watchlist status (${saveFailure ?? "first attempt"})`, async ({ page }) => {
    const entry = { ...movie, entry_id: "fixture-entry", queued_at: "2026-01-03", status: "watchlist" };
    let saved = false;
    let writes = 0;
    const firstWrite = Promise.withResolvers<void>();
    await page.route("**/auth/v1/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/token")) {
        return route.fulfill({ json: {
          access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
        } });
      }
      return route.fulfill({ json: user });
    });
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/catalog/movie/603") return route.fulfill({ json: movie });
      if (path === "/api/me/setup") return route.fulfill({ json: { setup_complete: true } });
      if (path === "/api/me/profile") return route.fulfill({ json: { id: user.id, display_name: "Fixture Viewer" } });
      if (path === "/api/me/watchlist/movie/603" && request.method() === "PUT") {
        expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
        expect(request.postData()).toBeNull();
        if (++writes === 1) {
          await firstWrite.promise;
          if (saveFailure !== null) {
            return route.fulfill({ status: saveFailure, json: { message: "Unable to save. Try again." } });
          }
        }
        saved = true;
        return route.fulfill({ status: 201, json: entry });
      }
      if (path === "/api/me/collection") return route.fulfill({ json: { items: saved ? [entry] : [] } });
      return route.fulfill({ json: { items: [], unseen_count: 0 } });
    });

    await signIn(page);

    await page.goto("/#/title/movie/603");
    try {
      await page.getByRole("button", { name: "+ Watchlist" }).click();
      await expect(page.getByRole("button", { name: "+ Watchlist" })).toBeDisabled();
      await expect(page.getByText("Added to Watchlist")).toHaveCount(0);
    } finally {
      firstWrite.resolve();
    }
    if (saveFailure !== null) {
      await expect(page.getByText("Unable to save. Try again.")).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Viewing status" })).toHaveCount(0);
      await page.getByRole("button", { name: "Retry", exact: true }).click();
    }
    await expect(page.getByText("Added to Watchlist")).toBeVisible();
    expect(writes).toBe(saveFailure === null ? 1 : 2);
    await page.reload();
    await expect(page.getByRole("button", { name: "✓ Saved", pressed: true })).toBeVisible();
  });
}

test("shows episode artwork and season progress, then previews unsaved profile edits", async ({ page }) => {
  await page.route("**/auth/v1/**", route => route.fulfill({ json: {
    access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
  } }));
  await page.route("https://image.tmdb.org/**", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="780" height="440"><rect width="100%" height="100%" fill="#234567"/></svg>',
  }));
  await page.route("**/api/**", route => {
    const { pathname } = new URL(route.request().url());
    const json = (data: unknown) => route.fulfill({ json: data });
    if (pathname === "/api/me/setup") return json({ setup_complete: true });
    if (pathname === "/api/me/profile") return json({
      id: user.id, display_name: "Fixture Viewer", handle: "viewer", bio: "", visibility: "public",
      post_count: 0, follower_count: 0, following_count: 0,
    });
    if (pathname === "/api/me/collection") return json({ items: [
      { entry_id: "show", id: 42, media_type: "tv", status: "watching", season_number: 1, episode_number: 1, season_watched: 1 },
    ] });
    if (pathname === "/api/catalog/tv/42") return json({
      id: 42, media_type: "tv", name: "Severance", backdrop_path: "/backdrop.jpg", seasons: [{ season_number: 1, name: "Season 1", episode_count: 2 }],
    });
    if (pathname === "/api/me/saved-titles/show/episodes") {
      const first = { season_number: 1, episode_number: 1 };
      return json({ items: [first], last_watched: first });
    }
    if (pathname === "/api/catalog/tv/42/seasons/1") return json({ episodes: [
      { episode_number: 1, name: "Pilot" }, { episode_number: 2, name: "Half Loop", still_path: "/still.jpg" },
    ] });
    return json({ items: [], unseen_count: 0 });
  });
  await signIn(page);
  const card = page.getByRole("article", { name: "Severance" });
  await expect(card.locator("img.media-art")).toHaveAttribute("src", /\/still\.jpg$/);
  await expect(card.getByRole("progressbar")).toHaveAttribute("value", "1");
  await expect(card.getByRole("progressbar")).toHaveAttribute("max", "2");
  await expect(card.getByRole("button", { name: /Mark watched · Severance · S1 E2/ })).toBeVisible();
  await page.goto("/#/library/watching");
  const entry = page.getByRole("article", { name: "Severance" });
  await expect(entry.getByText("S1 E2 · Half Loop")).toBeVisible();
  await expect(entry.getByRole("progressbar")).toHaveAttribute("value", "1");
  await expect(entry.getByRole("button", { name: /Mark watched · Severance/ })).toBeVisible();
  await page.goto("/#/profile/me/settings/profile");
  await page.getByLabel("Display name").fill("Updated viewer");
  await page.getByLabel("Bio", { exact: true }).fill("Friday movie nights");
  await page.getByLabel("Profile privacy").selectOption("private");
  if (page.viewportSize()!.width >= 1170) {
    const preview = page.getByRole("complementary", { name: "Profile preview" });
    await expect(preview).toContainText("Updated viewer");
    await expect(preview).toContainText("Friday movie nights");
    await expect(preview).toContainText("Approved followers only");
    const first = await page.locator("#profile-settings-profile summary").boundingBox();
    const last = await page.locator("#profile-settings-account summary").boundingBox();
    expect(last!.y - first!.y).toBeLessThan(300);
  }
  await expect(page.getByRole("button", { name: "Save profile" })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("keeps View stats stationary while favorites load", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 319, height: 480 });
  const favorites = Promise.withResolvers<void>();
  await page.route("**/auth/v1/**", route => route.fulfill({ json: {
    access_token: accessToken, refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user,
  } }));
  await page.route("**/api/**", async route => {
    const { pathname } = new URL(route.request().url());
    const json = (data: unknown) => route.fulfill({ json: data });
    if (pathname === "/api/me/setup") return json({ setup_complete: true });
    if (pathname === "/api/me/profile") return json({
      id: user.id, display_name: "Fixture Viewer", handle: "viewer", bio: "", visibility: "public",
      post_count: 0, follower_count: 0, following_count: 0,
    });
    if (pathname === "/api/me/favorite-titles") {
      await favorites.promise;
      return json({ items: [movie] });
    }
    if (pathname === "/api/me/statistics") return json({ period: "month", movies: 0, episodes: 0, minutes: 0,
      rating: null, rated: 0, genres: [], actors: [], trend: [], distribution: [], today: "2026-12-15", first: "2026-12-01" });
    if (pathname === "/api/me/stats") return json({
      titles: 0, movies: 0, shows: 0, ratings: [], next_offset: null,
      catalog: { minutes: 0, runtime_titles: 0, genre_titles: 0, genres: [] },
    });
    return json({ items: [], unseen_count: 0 });
  });
  await signIn(page);
  await page.goto("/#/profile/me");
  const stats = page.getByRole("button", { name: "View stats" });
  await expect(page.getByText("Loading favorites…")).toBeVisible();
  await expect(page.getByText("Movies watched")).toBeVisible();
  const before = await stats.boundingBox();
  favorites.resolve();
  await expect(page.getByText("The Matrix", { exact: true }).first()).toBeVisible();
  expect((await stats.boundingBox())!.y).toBeCloseTo(before!.y, 0);
  await stats.click();
  await expect(page.getByRole("heading", { name: "Statistics" })).toBeVisible();
});
