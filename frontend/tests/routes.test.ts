import { expect, it } from "vitest";
import { hashToRoute, routeToHash } from "../src/data/routes";

it.each([
  "#/home", "#/discover", "#/discover?type=tv&shelf=gems", "#/library", "#/library/watching", "#/stats", "#/account",
  "#/library/ratings?type=tv&unrated=1", "#/library/watched?view=timeline&q=A+title&sort=oldest",
  "#/search?q=Title&type=movie&genre=Drama&year=2024-2025&services=1", "#/search?q=Name&type=actor", "#/search?q=Name&type=director",
  "#/search?q=Buffy+%26+Angel", "#/search?q=Buffy&type=tv&page=2", "#/search?q=maya&type=user", "#/community", "#/community/everyone", "#/community/messages",
  "#/title/movie/123", "#/title/tv/456", "#/title/tv/456/progress",
  "#/cast-crew/12/acting", "#/cast-crew/12/director", "#/cast-crew/12/creator",
  "#/profile/me", "#/profile/12345678-1234-1234-1234-123456789abc", "#/profile/me/settings",
  ...["profile", "taste", "people", "data", "account"].map(section => `#/profile/me/settings/${section}`),
])("round-trips %s", hash => {
  expect(routeToHash(hashToRoute(hash))).toBe(hash);
});

it.each([
  ["#/library/paused", "#/library/watching"],
  ["#/library/completed", "#/library/watched"],
  ["#/library/dropped", "#/library/watched?hidden=1"],
  ["#/feed", "#/community"],
  ["#/activity", "#/community"],
  ["#/feed?feed=public", "#/community/everyone"],
  ["#/activity/everyone", "#/community/everyone"],
  ["#/activity?feed=inbox", "#/community/messages"],
  ["#/activity/inbox", "#/community/messages"],
  ["#/community/shared-titles", "#/community/messages"],
  ["#/profile/me/tastes", "#/profile/me/settings/taste"],
  ["#/profile/me/settings/recommendations", "#/profile/me/settings/taste"],
  ["#/profile/me/reviews", "#/profile/me"],
  ["#/featured", "#/home"],
  ["#/title/movie/7/", "#/title/movie/7"],
  ["", "#/home"],
  ["#/unknown", "#/home"],
])("resolves %s to %s", (hash, canonical) => {
  expect(routeToHash(hashToRoute(hash))).toBe(canonical);
});

it.each(["#/title/movie/abc", "#/title/podcast/1", "#/title/tv/2147483648", "#/title/movie/1/progress"])(
  "distinguishes an invalid title URL from an unknown page (%s)", hash => {
    expect(hashToRoute(hash)).toEqual({ name: "title-not-found" });
  },
);

it.each(["0", "01", "-1", "1e2", "2147483648", "9007199254740991", "%2F1", "١٢"])(
  "rejects invalid title IDs (%s)", value => {
    expect(hashToRoute(`#/title/movie/${value}`)).toEqual({ name: "title-not-found" });
  },
);

it.each(["-1", "0", "1", "501", "3.5", "Infinity", "NaN"])(
  "falls back to the first search page for %s", value => {
    expect(routeToHash(hashToRoute(`#/search?q=show&page=${value}`))).toBe("#/search?q=show");
  },
);

it.each(["not-a-uuid", "------------------------------------", "%2F%2Fexample.invalid", "%E0%A4%A"])(
  "drops an invalid shared profile hint (%s)", value => {
    expect(routeToHash(hashToRoute(`#/title/tv/42?profile=${value}`))).toBe("#/title/tv/42");
    expect(routeToHash(hashToRoute(`#/account?profile=${value}`))).toBe("#/account");
  },
);

it("keeps the maximum title ID and normalizes an uppercase profile UUID", () => {
  expect(routeToHash(hashToRoute("#/title/tv/2147483647/progress?profile=ABCDEF12-ABCD-ABCD-ABCD-ABCDEF123456"))).toBe(
    "#/title/tv/2147483647/progress?profile=abcdef12-abcd-abcd-abcd-abcdef123456",
  );
});
