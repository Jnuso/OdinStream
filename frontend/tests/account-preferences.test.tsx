// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import Account, { AccountFavorites, AccountPreferences } from "../src/components/Account";
import { createPreferencesCache } from "../src/data/preferencesCache";

vi.mock("../src/data/auth", () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({ error: null }) } } }));

type Preferences = { favorite_genres: string[]; streaming_services: string[] };
const session = (id: string, token = id) => ({ user: { id, email: `${id}@example.test` }, access_token: token }) as Session;
const props = { recovery: false, callbackError: null, onClearCallbackError: () => {}, onRecoveryComplete: () => {}, onDeleted: () => {} };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function TastePanel({ session, preferencesCache }: { session: Session | null; preferencesCache?: ReturnType<typeof createPreferencesCache> }) {
  return session ? <AccountPreferences key={session.user.id} token={session.access_token} cache={preferencesCache} /> : null;
}

it("caches a completed save for its original account and prevents duplicate submissions", async () => {
  let finish!: (response: Response) => void;
  const initial = { favorite_genres: [], streaming_services: [] };
  const request = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(response(initial)));
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const cache = createPreferencesCache("a");
  const store = vi.spyOn(cache, "store");
  const view = render(<AccountPreferences key="a" token="a" cache={cache} onChange={changed} />);
  const form = (await screen.findByRole("button", { name: "Save taste" })).closest("form")!;
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  expect(request.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  view.rerender(<AccountPreferences key="b" token="b" onChange={changed} />);
  await screen.findByRole("button", { name: "Save taste" });
  await act(async () => finish(response({ favorite_genres: ["Drama"], streaming_services: [] })));
  expect(changed).not.toHaveBeenCalled();
  expect(store).toHaveBeenCalledWith({ favorite_genres: ["Drama"], streaming_services: [] });
  expect((screen.getByRole("checkbox", { name: "Drama" }) as HTMLInputElement).checked).toBe(false);
});

it("invalidates persisted favorites after settings closes without updating the closed panel", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn((input: RequestInfo | URL, init?: RequestInit) => init?.method === "DELETE"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(response({ items: String(input).endsWith("favorite-titles")
      ? [{ id: 603, media_type: "movie", name: "The Matrix" }] : [] })));
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const persisted = vi.fn();
  const view = render(<AccountFavorites token="a" onChange={changed} onPersisted={persisted} />);
  const remove = await screen.findByRole("button", { name: "Remove The Matrix, movie" });
  act(() => { remove.click(); remove.click(); });
  expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
  view.unmount();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(persisted).toHaveBeenCalledTimes(1);
  expect(changed).not.toHaveBeenCalled();
});

it("opens with preloaded preferences and caches the server-confirmed save", async () => {
  const initial = { favorite_genres: ["Drama"], streaming_services: [] };
  const updated = { favorite_genres: ["Drama", "Comedy"], streaming_services: [] };
  const preferencesFetch = vi.fn()
    .mockResolvedValueOnce(response(initial))
    .mockResolvedValueOnce(response(updated));
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => String(input).includes("/streaming-services")
    ? Promise.resolve(response({}, 503))
    : preferencesFetch());
  const preferencesCache = createPreferencesCache("a");
  await preferencesCache.load();
  const view = render(<TastePanel session={session("a")} preferencesCache={preferencesCache} />);
  expect((screen.getByRole("checkbox", { name: "Drama" }) as HTMLInputElement).checked).toBe(true);
  expect(preferencesFetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("checkbox", { name: "Comedy" }));
  fireEvent.click(screen.getByRole("button", { name: "Save taste" }));
  await screen.findByText("Taste saved.");
  view.unmount();
  render(<TastePanel session={session("a")} preferencesCache={preferencesCache} />);
  expect((screen.getByRole("checkbox", { name: "Comedy" }) as HTMLInputElement).checked).toBe(true);
  expect(preferencesFetch).toHaveBeenCalledTimes(2);
});

it("loads, saves, and reloads preferences separately for each account", async () => {
  const stored: Record<string, Preferences> = {
    a: { favorite_genres: ["Drama"], streaming_services: ["Hulu"] },
    b: { favorite_genres: [], streaming_services: [] },
  };
  const requests: { token: string; method: string; body?: Preferences }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("Authorization")?.replace("Bearer ", "") ?? "";
    const user = token === "refreshed-a" ? "a" : token;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Preferences : undefined;
    requests.push({ token, method, body });
    if (body) stored[user] = body;
    return response(stored[user]);
  }));
  const view = render(<TastePanel session={session("a")} />);
  expect((await screen.findByRole("checkbox", { name: "Drama" }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("checkbox", { name: "Hulu" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Comedy" }));
  view.rerender(<TastePanel session={session("a", "refreshed-a")} />);
  expect((screen.getByRole("checkbox", { name: "Comedy" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Hulu" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Netflix" }));
  fireEvent.click(screen.getByRole("button", { name: "Save taste" }));
  await screen.findByText("Taste saved.");
  expect(requests.at(-1)).toEqual({ token: "refreshed-a", method: "PUT", body: { favorite_genres: ["Drama", "Comedy"], streaming_services: ["Netflix"] } });
  view.rerender(<TastePanel session={null} />);
  expect(screen.queryByText("Genres and streaming services")).toBeNull();
  view.rerender(<TastePanel session={session("b")} />);
  await screen.findByText(/Choose favorites/);
  expect((screen.getByRole("checkbox", { name: "Drama" }) as HTMLInputElement).checked).toBe(false);
  view.rerender(<TastePanel session={session("a")} />);
  await waitFor(() => expect((screen.getByRole("checkbox", { name: "Comedy" }) as HTMLInputElement).checked).toBe(true));
  expect((screen.getByRole("checkbox", { name: "Netflix" }) as HTMLInputElement).checked).toBe(true);
});

it("allows a failed load to be retried without showing empty values as saved", async () => {
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async () => ++attempts === 1
    ? response({ message: "Preferences unavailable" }, 503)
    : response({ favorite_genres: ["Action"], streaming_services: [] })));
  render(<TastePanel session={session("a")} />);
  expect((await screen.findByRole("alert")).textContent).toBe("Preferences unavailable");
  expect(screen.queryByRole("button", { name: "Save taste" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading taste" }));
  expect((await screen.findByRole("checkbox", { name: "Action" }) as HTMLInputElement).checked).toBe(true);
});

it("keeps edits visible and reports a failed save", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT"
    ? response({ message: "Save failed" }, 503)
    : response({ favorite_genres: [], streaming_services: [] })));
  render(<TastePanel session={session("a")} />);
  const comedy = await screen.findByRole("checkbox", { name: "Comedy" }) as HTMLInputElement;
  fireEvent.click(comedy);
  fireEvent.click(screen.getByRole("button", { name: "Save taste" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Save failed");
  expect(comedy.checked).toBe(true);
  expect(screen.queryByText("Taste saved.")).toBeNull();
});

it("requires explicit confirmation and password before deleting an account", async () => {
  const deleted = vi.fn();
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "DELETE"
    ? new Response(null, { status: 204 })
    : response({ favorite_genres: [], streaming_services: [] }));
  vi.stubGlobal("fetch", fetchMock);
  render(<Account {...props} onDeleted={deleted} session={session("a", "delete-token")} />);
  await screen.findByText("Delete account");
  const deleteButton = screen.getByRole("button", { name: "Permanently delete account" });
  expect((deleteButton as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "password" } });
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
  fireEvent.click(deleteButton);
  await waitFor(() => expect(deleted).toHaveBeenCalledOnce());
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE" && init.body === JSON.stringify({ password: "password" }))).toBe(true);
});

it("clears deletion confirmation on account changes and ignores the old account's completion", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  const deleted = vi.fn();
  const view = render(<Account {...props} onDeleted={deleted} session={session("a")} />);
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "first-password" } });
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
  const form = screen.getByRole("button", { name: "Permanently delete account" }).closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(request).toHaveBeenCalledOnce();
  view.rerender(<Account {...props} onDeleted={deleted} session={session("b")} />);
  expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("Type DELETE to confirm") as HTMLInputElement).value).toBe("");
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(deleted).not.toHaveBeenCalled();
  expect(screen.getByText("b@example.test")).toBeTruthy();
});

it("keeps a deletion draft on token refresh and submits with the refreshed token", async () => {
  const request = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);
  const deleted = vi.fn();
  const view = render(<Account {...props} onDeleted={deleted} session={session("a")} />);
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "current-password" } });
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
  view.rerender(<Account {...props} onDeleted={deleted} session={session("a", "refreshed-a")} />);
  fireEvent.click(screen.getByRole("button", { name: "Permanently delete account" }));
  await waitFor(() => expect(deleted).toHaveBeenCalledOnce());
  expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe("Bearer refreshed-a");
});

it("opens the full catalog separately and saves a selection from it", async () => {
  const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
  const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
  });
  const initial = { favorite_genres: [], streaming_services: ["Amazon Prime Video", "Amazon Prime Video with Ads"] };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("view=directory")) return response({ items: ["Netflix", "MUBI"] });
    if (String(input).endsWith("/streaming-services/popular")) return response({ items: ["Netflix"] });
    return response(init?.body ? JSON.parse(String(init.body)) : initial);
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    render(<TastePanel session={session("a")} />);
    const open = await screen.findByRole("button", { name: "View full catalog" });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("view=directory"))).toBe(false);
    expect(screen.queryByRole("checkbox", { name: "MUBI" })).toBeNull();
    const prime = screen.getByRole("checkbox", { name: "Prime Video" }) as HTMLInputElement;
    expect(prime.checked).toBe(true);
    fireEvent.click(prime);
    expect(screen.queryByRole("checkbox", { name: "Prime Video" })).toBeNull();
    open.focus();
    fireEvent.click(open);
    const catalog = screen.getByRole("dialog", { name: "Streaming service catalog" });
    fireEvent.click(await within(catalog).findByRole("checkbox", { name: "MUBI" }));
    fireEvent.click(within(catalog).getByRole("button", { name: "Back to services" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
    expect((screen.getByRole("checkbox", { name: "MUBI" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save taste" }));
    await screen.findByText("Taste saved.");
    expect(fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body).toBe(
      JSON.stringify({ ...initial, streaming_services: ["MUBI"] }),
    );
  } finally {
    cleanup();
    if (show) Object.defineProperty(HTMLDialogElement.prototype, "showModal", show);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    if (close) Object.defineProperty(HTMLDialogElement.prototype, "close", close);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  }
});


it("keeps a confirmed save when the panel closes before the response", async () => {
  let finish!: (response: Response) => void;
  const initial = { favorite_genres: ["Drama"], streaming_services: [] };
  const saved = { favorite_genres: ["Drama", "Comedy"], streaming_services: [] };
  const cache = createPreferencesCache("a");
  cache.store(initial);
  vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(response({}, 503))));
  const persisted = vi.fn();
  const view = render(<AccountPreferences token="a" cache={cache} onPersisted={persisted} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Comedy" }));
  fireEvent.click(screen.getByRole("button", { name: "Save taste" }));
  view.unmount();
  await act(async () => finish(response(saved)));
  expect(persisted).toHaveBeenCalledOnce();
  render(<AccountPreferences token="a" cache={cache} />);
  expect((screen.getByRole("checkbox", { name: "Comedy" }) as HTMLInputElement).checked).toBe(true);
});

it("updates the renewed token cache when a pending preference save completes", async () => {
  let finish!: (response: Response) => void;
  const initial = { favorite_genres: [], streaming_services: [] };
  const saved = { favorite_genres: ["Comedy"], streaming_services: [] };
  const cache = createPreferencesCache("a");
  const renewed = createPreferencesCache("renewed-a");
  cache.store(initial);
  renewed.store(initial);
  vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(response({}, 503))));
  const view = render(<AccountPreferences token="a" cache={cache} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Comedy" }));
  fireEvent.click(screen.getByRole("button", { name: "Save taste" }));
  view.rerender(<AccountPreferences token="renewed-a" cache={renewed} />);
  await act(async () => finish(response(saved)));
  expect(cache.peekFresh()).toEqual(saved);
  expect(renewed.peekFresh()).toEqual(saved);
});


it.each([200, 503])("preserves preference save focus through HTTP %s", async status => {
  let finish!: (response: Response) => void;
  const initial = { favorite_genres: ["Drama"], streaming_services: [] };
  const cache = createPreferencesCache("a");
  cache.store(initial);
  vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT"
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(response({}, 503))));
  render(<AccountPreferences token="a" cache={cache} />);
  const save = screen.getByRole("button", { name: "Save taste" });
  save.focus();
  fireEvent.click(save);
  expect(document.activeElement).toBe(save);
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("checkbox", { name: "Drama" }).matches(":disabled")).toBe(true);
  await act(async () => finish(response(status === 200 ? initial : { message: "Try saving again." }, status)));
  expect(document.activeElement).toBe(save);
  expect(save.getAttribute("aria-disabled")).toBe("false");
  if (status === 503) expect(screen.getByRole("alert").textContent).toContain("Try saving again.");
  else expect(screen.getByRole("status").textContent).toContain("Taste saved.");
});


it.each([false, true])("keeps favorite controls usable without stealing moved focus (%s)", async moveAway => {
  let finish!: (response: Response) => void;
  const item = { id: 603, media_type: "movie", name: "The Matrix", release_date: "1999-03-31" };
  const request = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method) return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(response({ items: String(input).includes("/catalog/search") ? [item] : [] }));
  });
  vi.stubGlobal("fetch", request);
  render(<><AccountFavorites token="a" /><button>Leave focus here</button></>);
  const query = await screen.findByLabelText("Title");
  fireEvent.change(query, { target: { value: "Matrix" } });
  const add = await screen.findByRole("button", { name: /Add The Matrix, Movie .*1999/ });
  add.focus();
  fireEvent.click(add);
  fireEvent.click(add);
  expect(document.activeElement).toBe(add);
  expect(request.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  const elsewhere = screen.getByRole("button", { name: "Leave focus here" });
  if (moveAway) elsewhere.focus();
  await act(async () => finish(new Response(null, { status: 204 })));
  const remove = screen.getByRole("button", { name: "Remove The Matrix, movie" });
  expect(document.activeElement).toBe(moveAway ? elsewhere : remove);
  remove.focus();
  fireEvent.click(remove);
  expect(document.activeElement).toBe(remove);
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(document.activeElement).toBe(query);
  expect(screen.queryByRole("button", { name: "Remove The Matrix, movie" })).toBeNull();
});
