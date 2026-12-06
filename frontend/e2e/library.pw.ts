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

for (const saveFailure of [null, 429, 503]) {
  test(`saves a movie and reloads the watchlist status (${saveFailure ?? "first attempt"})`, async ({ page }) => {
    const entry = { id: "fixture-entry", media_type: "movie", tmdb_id: 603, status: "watchlist" };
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
      if (path === "/api/me/saved-titles" && request.method() === "POST") {
        expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
        expect(request.postDataJSON()).toEqual({ media_type: "movie", tmdb_id: 603, status: "watchlist" });
        if (++writes === 1) {
          await firstWrite.promise;
          if (saveFailure !== null) {
            return route.fulfill({ status: saveFailure, json: { message: "Unable to save. Try again." } });
          }
        }
        saved = true;
        return route.fulfill({ status: 201, json: entry });
      }
      if (path === "/api/me/saved-titles") return route.fulfill({ json: { items: saved ? [entry] : [] } });
      return route.fulfill({ json: { items: [], unseen_count: 0 } });
    });

    await signIn(page);

    await page.goto("/#/title/movie/603");
    try {
      await page.getByRole("button", { name: "Add to watchlist" }).click();
      await expect(page.getByRole("button", { name: "Adding…" })).toBeDisabled();
      await expect(page.getByText("Added to your watchlist.")).toHaveCount(0);
    } finally {
      firstWrite.resolve();
    }
    if (saveFailure !== null) {
      await expect(page.getByText("Unable to save. Try again.")).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Viewing status" })).toHaveCount(0);
      await page.getByRole("button", { name: "Add to watchlist" }).click();
    }
    await expect(page.getByText("Added to your watchlist.")).toBeVisible();
    expect(writes).toBe(saveFailure === null ? 1 : 2);
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Viewing status" })).toHaveValue("watchlist");
  });
}
