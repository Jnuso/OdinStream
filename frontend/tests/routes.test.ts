import { expect, it } from "vitest";
import { hashToRoute, routeToHash } from "../src/data/routes";

it.each([
  "#/home", "#/library", "#/library/watching", "#/stats", "#/account",
  "#/search?q=Buffy+%26+Angel", "#/search?q=Buffy&type=tv&page=2", "#/activity", "#/activity/everyone", "#/activity/inbox",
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
  ["#/feed", "#/activity"],
  ["#/feed?feed=public", "#/activity/everyone"],
  ["#/activity?feed=inbox", "#/activity/inbox"],
  ["#/profile/me/tastes", "#/profile/me/settings/taste"],
  ["#/profile/me/settings/recommendations", "#/profile/me/settings/taste"],
  ["#/profile/me/reviews", "#/profile/me"],
  ["#/discover", "#/home"],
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
