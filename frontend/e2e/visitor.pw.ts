import { expect, test } from "@playwright/test";

const show = {
  id: 42, media_type: "tv", name: "Severance", overview: "Office workers lead separate lives.",
  poster_path: null, release_date: "2022-01-01", genres: ["Drama"],
  seasons: [{ season_number: 1, name: "Season 1", episode_count: 1 }],
  availability: { flatrate: ["Example Stream"], rent: [], buy: [], link: null },
};

test("enlarges movie and show posters and cast portraits, then restores focus on close", async ({ page }) => {
  const person = { id: 7, name: "Adam Scott", profile_path: "/portrait.jpg" };
  await page.route("**/api/catalog/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/catalog/tv/42") return route.fulfill({ json: { ...show, poster_path: "/poster.jpg" } });
    if (path === "/api/catalog/movie/43") {
      return route.fulfill({ json: { ...show, id: 43, media_type: "movie", name: "Example Movie", poster_path: "/poster.jpg" } });
    }
    if (path === "/api/catalog/people/7") return route.fulfill({ json: person });
    return route.fulfill({ json: { items: [] } });
  });
  await page.route("https://image.tmdb.org/**", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="780" height="1170"><rect width="100%" height="100%"/></svg>',
  }));

  for (const { path, label, imagePath } of [
    { path: "/#/title/movie/43", label: "Example Movie poster", imagePath: "/w780/poster.jpg" },
    { path: "/#/title/tv/42", label: "Severance poster", imagePath: "/w780/poster.jpg" },
    { path: "/#/cast-crew/7/acting", label: "Adam Scott portrait", imagePath: "/h632/portrait.jpg" },
  ]) {
    await page.goto(path);
    const trigger = page.getByRole("button", { name: `Enlarge ${label}` });
    await expect(trigger).toBeVisible();
    const thumbnailWidth = (await trigger.boundingBox())!.width;
    await trigger.click();

    const preview = page.getByRole("dialog", { name: label });
    const image = preview.getByRole("img", { name: label });
    await expect(image).toHaveAttribute("src", `https://image.tmdb.org/t/p${imagePath}`);
    await expect.poll(async () => (await image.boundingBox())?.width ?? 0).toBeGreaterThan(thumbnailWidth);
    const close = preview.getByRole("button", { name: `Close ${label}` });
    await expect(close.locator("img")).toHaveCSS("width", "16px");
    await expect(close.locator("img")).toHaveCSS("height", "16px");
    await expect.poll(() => preview.evaluate(dialog => ({
      horizontal: dialog.scrollWidth - dialog.clientWidth,
      vertical: dialog.scrollHeight - dialog.clientHeight,
    }))).toEqual({ horizontal: 0, vertical: 0 });
    await expect(close).toBeFocused();
    await close.click();
    await expect(preview).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.press("Enter");
    await expect(preview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});

test("searches by keyboard, opens a title, and browses its season", async ({ page, isMobile }) => {
  let titleRequests = 0;
  let episodeRequests = 0;
  await page.route("**/api/catalog/**", async route => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/catalog/search":
        return route.fulfill({ json: { items: [show], page: 1, total_pages: 1 } });
      case "/api/catalog/people/search":
        return route.fulfill({ json: { items: [], page: 1, total_pages: 1 } });
      case "/api/catalog/tv/42":
        titleRequests += 1;
        return route.fulfill({ json: show });
      case "/api/catalog/tv/42/seasons/1":
        episodeRequests += 1;
        return route.fulfill({ json: { episodes: [{ episode_number: 1, name: "Good News About Hell" }] } });
      default:
        return route.fulfill({ json: { items: [] } });
    }
  });

  await page.goto("/");
  if (isMobile) await page.getByRole("button", { name: "Search", exact: true }).click();
  else await page.getByRole("searchbox", { name: "Search catalog" }).press("S");
  const quick = page.getByRole("dialog", { name: "Quick search" });
  const search = quick.getByRole("searchbox");
  await expect(search).toBeFocused();
  await search.fill(show.name);
  await expect(quick.getByRole("button", { name: /Severance/ })).toBeVisible();
  await search.press("Enter");
  await expect(page.getByText("1 result for “Severance”.")).toBeAttached();
  const poster = page.getByRole("link", { name: "Preview Severance" });
  await poster.press("Enter");
  const preview = page.getByRole("dialog", { name: "Quick preview" });
  await expect(preview.getByText(show.overview)).toBeVisible();
  await expect.poll(() => titleRequests).toBe(1);
  await preview.getByRole("link", { name: "Full show page" }).press("Enter");

  await expect(page).toHaveURL(/#\/title\/tv\/42$/);
  await expect(page.getByRole("heading", { name: show.name, exact: true })).toBeFocused();
  await expect(page.getByText("Example Stream", { exact: true })).toBeVisible();
  await expect(page.getByText("Availability data provided by JustWatch.")).toBeVisible();
  await expect.poll(() => episodeRequests).toBe(1);
  await expect(page.getByRole("combobox", { name: "Season" })).toHaveValue("1");
  await expect(page.getByText("Good News About Hell")).toBeVisible();
  expect(titleRequests).toBe(1);
  expect(episodeRequests).toBe(1);
});

test("can retry partial search and copy a deep link after clipboard denial", async ({ page }) => {
  let peopleAvailable = false;
  await page.route("**/api/catalog/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/catalog/people/search" && !peopleAvailable) {
      return route.fulfill({ status: 503, json: {} });
    }
    if (path === "/api/catalog/tv/42") return route.fulfill({ json: show });
    return route.fulfill({ json: { items: [], page: 1, total_pages: 1 } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => { throw new DOMException("Clipboard denied", "NotAllowedError"); } },
    });
  });

  await page.goto("/#/search?q=fixture");
  const retry = page.getByRole("button", { name: "Retry search results" });
  await expect(retry).toBeVisible();
  await expect(page.getByText("No matches. Try a different name or filter.")).toHaveCount(0);
  peopleAvailable = true;
  await retry.click();
  await expect(page.getByText("No matches. Try a different name or filter.")).toBeVisible();

  await page.goto("/#/title/tv/42");
  await expect(page.getByRole("link", { name: "Text a friend" })).toHaveAttribute("href", /^sms:.*body=/);
  await page.getByRole("button", { name: "Copy link" }).click();
  const field = page.getByRole("textbox", { name: "Public title link" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(`${new URL(page.url()).origin}/#/title/tv/42`);
  await expect.poll(() => field.evaluate((element: HTMLInputElement) =>
    element.selectionStart === 0 && element.selectionEnd === element.value.length)).toBe(true);
});

test("opens a shared profile prompt without fetching private data as a guest", async ({ page }) => {
  const profile = "11111111-1111-4111-8111-111111111111";
  const protectedRequests: string[] = [];
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/catalog/tv/42") return route.fulfill({ json: show });
    if (path.startsWith("/api/profiles/") || path.startsWith("/api/me/")) protectedRequests.push(path);
    return route.fulfill({ status: 401, json: { message: "Sign in to continue." } });
  });

  await page.goto(`/#/title/tv/42?profile=${profile}`);
  await expect(page.getByRole("heading", { name: show.name, exact: true })).toBeVisible();
  await page.getByRole("link", { name: "View shared profile" }).click();
  await expect(page).toHaveURL(new RegExp(`#/account\\?profile=${profile}$`));
  expect(protectedRequests).toEqual([]);
});

test("keeps the second season selected when an older request finishes late", async ({ page }) => {
  let completeFirst!: () => void;
  const waitForSecond = new Promise<void>(resolve => { completeFirst = resolve; });
  await page.route("**/api/catalog/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/seasons/1")) {
      await waitForSecond;
      return route.fulfill({ json: { episodes: [{ episode_number: 1, name: "Old response" }] } });
    }
    if (path.endsWith("/seasons/2")) {
      return route.fulfill({ json: { episodes: [{ episode_number: 1, name: "Current response" }] } });
    }
    if (path.endsWith("/tv/42")) return route.fulfill({ json: {
      ...show, seasons: [...show.seasons, { season_number: 2, name: "Season 2", episode_count: 1 }],
    } });
    return route.fulfill({ json: { items: [] } });
  });

  const firstRequest = page.waitForRequest("**/seasons/1");
  await page.goto("/#/title/tv/42");
  await firstRequest;
  const season = page.getByRole("combobox", { name: "Season" });
  await season.selectOption("2");
  await expect(page.getByText("Current response")).toBeVisible();
  const firstResponse = page.waitForResponse("**/seasons/1");
  completeFirst();
  await (await firstResponse).finished();
  await expect(season).toHaveValue("2");
  await expect(page.getByText("Current response")).toBeVisible();
  await expect(page.getByText("Old response")).toHaveCount(0);
});

test("opens a missing title and offers a route back to Home", async ({ page }) => {
  await page.route("**/api/catalog/**", route => route.fulfill({
    status: 404, json: { error: "title_not_found", message: "Title not found." },
  }));
  await page.goto("/#/title/movie/2147483647");
  await expect(page.getByRole("heading", { name: "Title not found" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "#/home");
});
