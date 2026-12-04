const movie = "#/title/movie/27205"; // Inception
const actor = "#/cast-crew/6193/acting"; // Leonardo DiCaprio
const show = "#/title/tv/95396"; // Severance
const searchResults = ".catalog-page .catalog-results[aria-busy=false]";
const watchReady = ".catalog-watch[aria-busy=false]:not(:has([role=alert]))";
const titleComponents = [
  ["Title", ".catalog-detail h1"],
  ["Synopsis", ".catalog-detail h1 ~ p:not(:has(~ p))"],
  ["Poster", ".catalog-detail > :is(img.poster-image, .poster-fallback)"],
  ["Where to watch", watchReady],
  ["Reviews", ".title-reviews > p"],
  ["Cast", ".title-cast a[href$='/acting']"],
  ["Sharing controls", ".title-share-actions .share-buttons"],
];
const actorComponents = [
  ["Page shell", ".actor-filmography-title"],
  ["Profile", ".actor-profile:has(> .title-cast-photo) h1"],
  ["Portrait", ".actor-profile > .title-cast-photo img"],
  ["Biography", ".actor-bio"],
  ["Selected credits", ".actor-featured .title-cast-card"],
  ["Filmography", ".actor-filmography > li"],
];

export async function exerciseSite(page, site, measure, startupTimeout) {
  const button = name => page.getByRole("button", { name, exact: true });
  const navLink = name => page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name, exact: true });
  const go = hash => page.goto(site + "/" + hash, { waitUntil: "domcontentloaded", timeout: startupTimeout });
  const search = page.getByRole("searchbox", { name: "Search catalog" });
  const submit = async (query, viaButton = false) => {
    await search.fill(query);
    if (viaButton) await button("Search").click();
    else await search.press("Enter");
  };
  const searchItems = title => [
    ["Heading", ".catalog-page h1"],
    ["Search filters", ".search-filters"],
    ["Results", `${searchResults} a[href='${title}']`],
  ];

  await measure("Open Home", () => go(""), [
    ["Navigation", ".app-navigation"],
    ["Home heading", ".home-page h1"],
    ["Trending movies", "#trending [aria-label='Trending movies']"],
    ["Trending TV", "#trending [aria-label='Trending TV']"],
  ], { timeout: startupTimeout });

  await measure("Search for Inception", () => submit("Inception"), searchItems(movie), { hash: "#/search?q=Inception" });
  for (const [index, label, filter] of [[2, "Movies", "&type=movie"], [3, "Shows", "&type=tv"], [4, "Cast & crew", "&type=person"], [1, "All", ""]]) {
    await measure(`Search filter: ${label}`, () => button(label).click(), [
      ["Selected filter", `.search-filters button:nth-child(${index})[aria-pressed=true]`],
      ["Results settled", searchResults],
    ], { hash: "#/search?q=Inception" + filter });
  }

  const movieResult = page.locator(`${searchResults} a[href='${movie}']`);
  await measure("Open Inception", () => movieResult.click(), titleComponents, { hash: movie });
  if (await page.locator(".catalog-detail h1").count()) {
    const moreCast = button("Show more cast");
    const cast = page.locator(".title-cast a[href$='/acting']");
    const castCount = await cast.count();
    await measure("Show more cast", () => moreCast.click(), [
      ["Added cast member", `.title-cast-list li:has(a[href$='/acting']):nth-child(${castCount + 1})`],
    ], { hash: movie, ifAvailable: moreCast });
    const country = page.locator(".watch-region select");
    const otherCountry = country.locator("option[value=GB]");
    await measure("Change watch country to United Kingdom", () => country.selectOption("GB"), [
      ["Region selected", ".watch-region select:has(option[value=GB]:checked)"],
      ["Watch options settled", `${watchReady}:has(option[value=GB]:checked)`],
    ], { hash: movie, ifAvailable: otherCountry });
    await measure("Restore watch country to United States", () => country.selectOption("US"), [
      ["Watch options settled", `${watchReady}:has(option[value=US]:checked)`],
    ], { hash: movie, ifAvailable: otherCountry });
    await measure("Copy movie link", () => button("Copy link").click(), [
      ["Copy feedback", ".title-share-actions [role=status]"],
    ], { hash: movie });
  }

  await measure("Open Leonardo DiCaprio from Inception", () => page.locator(`.title-cast a[href='${actor}']`).click(),
    actorComponents, { hash: actor });
  if (await page.locator(".actor-overview").count()) {
    const readMore = button("Read more");
    await measure("Expand actor biography", () => readMore.click(), [
      ["Expanded biography", ".actor-read-more[aria-expanded=true]"],
    ], { hash: actor, ifAvailable: readMore });
    const readLess = button("Read less");
    await measure("Collapse actor biography", () => readLess.click(), [
      ["Collapsed biography", ".actor-read-more[aria-expanded=false]"],
    ], { hash: actor, ifAvailable: readLess });
    await measure("Favorite actor as guest", () => button("Favorite").click(), [
      ["Sign-in prompt", ".actor-overview [role=status]"],
    ], { hash: actor });
    for (const [index, label] of [[2, "Movies"], [3, "TV"], [1, "All"]]) {
      await measure(`Filmography filter: ${label}`, () => button(label).click(), [
        ["Filtered filmography", `.actor-filters:has(button:nth-child(${index})[aria-pressed=true]) ~ .actor-filmography`],
      ], { hash: actor });
    }
    const moreCredits = button("Show more credits");
    const creditCount = await page.locator(".actor-credit-row").count();
    await measure("Show more credits", () => moreCredits.click(), [
      ["Added credit", `.actor-filmography li:nth-child(${creditCount + 1})`],
    ], { hash: actor, ifAvailable: moreCredits });
    await measure("Back from actor to movie", () => button("Back").click(), titleComponents, { hash: movie });
  }

  await measure("Search for Severance", () => submit("Severance", true), searchItems(show), { hash: "#/search?q=Severance" });
  await measure("Open Severance", () => page.locator(`${searchResults} a[href='${show}']`).click(), [
    ...titleComponents,
    ["Season buttons", ".catalog-seasons button[aria-expanded]"],
  ], { hash: show });
  const season = page.getByRole("button", { name: /^Season 1(?: \(|$)/ });
  await measure("Open Season 1", () => season.click(), [
    ["Expanded season", ".catalog-seasons > button[aria-expanded=true]"],
    ["Episodes", ".catalog-seasons ol > li"],
  ], { hash: show });
  const episodeReviews = page.getByRole("button", { name: /^Episode reviews for / }).first();
  await measure("Open first episode reviews", () => episodeReviews.click(), [
    ["Episode review panel", ".episode-reviews"],
  ], { hash: show });
  await measure("Close first episode reviews", () => episodeReviews.click(), [
    ["Collapsed reviews", ".catalog-seasons ol li:first-child:has(button[aria-expanded=false]):not(:has(.episode-reviews))"],
  ], { hash: show });
  await measure("Collapse Season 1", () => season.click(), [
    ["Collapsed episode list", ".catalog-seasons:not(:has(ol, [aria-expanded=true]))"],
  ], { hash: show });
  await measure("Back from show to search", () => button("Back").click(), searchItems(show), { hash: "#/search?q=Severance" });
  await measure("Clear search", () => button("Clear search").click(), [
    ["Cleared search", ".catalog-page:not(:has(.search-results-heading h2)) h1"],
  ], { hash: "#/search" });

  for (const [label, hash] of [["Library", "#/library"], ["Activity", "#/activity"], ["Profile", "#/profile/me"]]) {
    await measure(`Open ${label} as guest`, () => navLink(label).click(), [
      ["Page heading", ".app-main h1"],
      ["Sign-in prompt", ".app-main button.primary"],
    ], { hash });
  }
  await measure("Open Viewing stats as guest", () => go("#/stats"), [
    ["Stats heading", ".app-main h1"],
    ["Sign-in prompt", ".app-main button.primary"],
  ], { hash: "#/stats" });
  await measure("Open sign-in form", () => page.getByRole("banner").getByRole("link", { name: "Sign in" }).click(), [
    ["Account form", ".account-auth .account-form"],
    ["Sign-in submit", ".account-auth button[type=submit]"],
  ], { hash: "#/account" });
  await measure("Open create-account form", () => button("Create account").click(), [
    ["Create-account form", ".account-form:has(input[autocomplete=new-password])"],
  ], { hash: "#/account" });
  await measure("Return to sign-in form", () => page.getByRole("button", { name: "Sign in", exact: true }).click(), [
    ["Sign-in form", ".account-form:has(input[autocomplete=current-password])"],
  ], { hash: "#/account" });
  await measure("Open password reset form", () => button("Forgot password?").click(), [
    ["Email-only form", ".account-form:has(input[type=email]):not(:has(input[type=password]))"],
  ], { hash: "#/account" });
  await measure("Close password reset form", () => button("Back to sign in").click(), [
    ["Sign-in form", ".account-form:has(input[autocomplete=current-password])"],
  ], { hash: "#/account" });
  await measure("Return Home using main navigation", () => navLink("Home").click(), [
    ["Home heading", ".home-page h1"],
    ["Trending movies", "#trending [aria-label='Trending movies']"],
    ["Trending TV", "#trending [aria-label='Trending TV']"],
  ], { hash: "#/home" });
}
