import { expect, test } from "@playwright/test";

const show = {
  id: 42, media_type: "tv", name: "Severance", overview: "Office workers lead separate lives.",
  poster_path: null, release_date: "2022-01-01", genres: ["Drama"],
  seasons: [{ season_number: 1, name: "Season 1", episode_count: 1 }],
  availability: { flatrate: ["Example Stream"], rent: [], buy: [], link: null },
};

test("searches by keyboard, opens a title, and browses its season", async ({ page }) => {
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
  const search = page.getByRole("searchbox", { name: "Search catalog" });
  await search.fill(show.name);
  await search.press("Enter");
  await expect(page.getByText("1 result for “Severance”.")).toBeAttached();
  await expect.poll(() => titleRequests).toBe(1);
  await page.locator(".catalog-results").getByRole("link", { name: /^Severance/ }).press("Enter");

  await expect(page).toHaveURL(/#\/title\/tv\/42$/);
  await expect(page.getByRole("heading", { name: show.name, exact: true })).toBeFocused();
  await expect(page.getByText("Example Stream", { exact: true })).toBeVisible();
  await expect(page.getByText("Availability data provided by JustWatch.")).toBeVisible();
  await expect.poll(() => episodeRequests).toBe(1);
  await page.getByRole("button", { name: "Season 1 (1)" }).click();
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
  await expect(page.getByText("No results found. Try another search.")).toHaveCount(0);
  peopleAvailable = true;
  await retry.click();
  await expect(page.getByText("No results found. Try another search.")).toBeVisible();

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

  await page.goto("/#/title/tv/42");
  const firstRequest = page.waitForRequest("**/seasons/1");
  await page.getByRole("button", { name: "Season 1 (1)" }).click();
  await firstRequest;
  const secondSeason = page.getByRole("button", { name: "Season 2 (1)" });
  await secondSeason.click();
  await expect(page.getByText("Current response")).toBeVisible();
  const firstResponse = page.waitForResponse("**/seasons/1");
  completeFirst();
  await (await firstResponse).finished();
  await expect(secondSeason).toHaveAttribute("aria-expanded", "true");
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
