// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import FollowRequests from "../src/components/FollowRequests";
import { useFollowRequests } from "../src/data/useFollowRequests";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const changed = vi.fn();
const open = vi.fn();
function Harness({ owner = "me", reloadKey = 0 }: { owner?: string; reloadKey?: number }) {
  const model = useFollowRequests(owner, owner, true, reloadKey, changed);
  return <FollowRequests key={owner} model={model} onOpenProfile={open} />;
}
const people = [
  { user_id: "maya", display_name: "Maya", handle: "maya.watches", created_at: "2026-11-19T12:00:00Z" },
  { user_id: "leo", display_name: "Leo", handle: "leo", created_at: "2026-11-19T13:00:00Z" },
];
function fixture({ fail = false, paginated = false } = {}) {
  let items = [...people];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (init?.method === "POST") {
      if (fail) return new Response(JSON.stringify({ message: "Could not save this request." }), { status: 503 });
      items = items.filter(item => !url.pathname.includes(`/${item.user_id}/`));
      return new Response(null, { status: 204 });
    }
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return new Response(JSON.stringify({ items: paginated ? items.slice(offset, offset + 1) : items, next_offset: paginated && offset + 1 < items.length ? offset + 1 : null }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("approves and declines requests, updating the badge until none remain", async () => {
  const fetchMock = fixture(); render(<Harness />);
  await screen.findByRole("img", { name: "2 pending follow requests" });
  const approve = screen.getByRole("button", { name: "Approve Maya" });
  approve.focus();
  fireEvent.click(approve);
  await screen.findByRole("img", { name: "1 pending follow request" });
  expect(screen.queryByRole("button", { name: "Approve Maya" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Follow requests" })));
  const decline = screen.getByRole("button", { name: "Decline Leo" });
  decline.focus();
  fireEvent.click(decline);
  await screen.findByText("No pending follow requests.");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Follow requests" })));
  expect(screen.queryByRole("img")).toBeNull();
  expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/maya/approve") && init?.method === "POST")).toBe(true);
  expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/leo/decline") && init?.method === "POST")).toBe(true);
});

it("retains a request and its count when approval fails", async () => {
  fixture({ fail: true }); render(<Harness />);
  const approve = await screen.findByRole("button", { name: "Approve Maya" });
  approve.focus();
  fireEvent.click(approve);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not save");
  expect(screen.getByRole("button", { name: "Approve Maya" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "2 pending follow requests" })).toBeTruthy();
  expect(document.activeElement).toBe(approve);
});

it("does not move focus back when the viewer leaves a resolving request", async () => {
  fixture(); render(<><Harness /><button>Other action</button></>);
  const approve = await screen.findByRole("button", { name: "Approve Maya" });
  const other = screen.getByRole("button", { name: "Other action" });
  approve.focus();
  act(() => { approve.click(); other.focus(); });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Approve Maya" })).toBeNull());
  expect(document.activeElement).toBe(other);
});

it("loads additional requests and opens requester profiles", async () => {
  const fetchMock = fixture({ paginated: true }); render(<Harness />);
  await screen.findByRole("img", { name: "1 or more pending follow request" });
  fireEvent.click(screen.getByRole("button", { name: "More requests" }));
  await screen.findByRole("button", { name: "Approve Leo" });
  expect(screen.getByRole("img", { name: "2 pending follow requests" })).toBeTruthy();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("offset=1"))).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /Maya @maya.watches/ }));
  expect(open).toHaveBeenCalledWith("maya");
});

it.each([
  { name: "HTTP 503", body: { message: "Could not load more requests." }, status: 503 },
  { name: "a repeated offset", body: { items: [people[1]], next_offset: 1 }, status: 200 },
])("keeps loaded requests and retries after $name", async ({ body, status }) => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [people[0]], next_offset: 1 }))
    .mockResolvedValueOnce(Response.json(body, { status }))
    .mockResolvedValueOnce(Response.json({ items: people, next_offset: null }));
  vi.stubGlobal("fetch", fetchMock);
  render(<Harness />);

  fireEvent.click(await screen.findByRole("button", { name: "More requests" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not load");
  expect(screen.getByRole("button", { name: "Approve Maya" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve Leo" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "More requests" }));

  await screen.findByRole("button", { name: "Approve Leo" });
  expect(screen.getAllByRole("button", { name: "Approve Maya" })).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetchMock.mock.calls.slice(1).map(([url]) => new URL(String(url), window.location.origin).searchParams.get("offset")))
    .toEqual(["1", "1"]);
});

it("stops refreshing when the API repeats an offset before reaching the loaded range", async () => {
  const first = { items: [people[0]], next_offset: 1 };
  const fetchMock = vi.fn()
    .mockRejectedValue(new Error("Unexpected extra page request"))
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json({ items: [people[1]], next_offset: null }))
    .mockResolvedValueOnce(Response.json(first))
    .mockResolvedValueOnce(Response.json({ items: [people[0]], next_offset: 1 }));
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<Harness />);
  fireEvent.click(await screen.findByRole("button", { name: "More requests" }));
  await screen.findByRole("button", { name: "Approve Leo" });

  view.rerender(<Harness reloadKey={1} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not load the next page");
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(screen.getByRole("button", { name: "Approve Leo" })).toBeTruthy();
});

it("clears another account's requests immediately on account change", async () => {
  const original = fixture();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Headers(init?.headers).get("Authorization") === "Bearer other" ? pending : original(input, init)));
  const view = render(<Harness />);
  await screen.findByRole("button", { name: "Approve Maya" });
  view.rerender(<Harness owner="other" />);
  expect(screen.queryByRole("button", { name: "Approve Maya" })).toBeNull();
  expect(screen.queryByRole("img")).toBeNull();
  await act(async () => finish(new Response(JSON.stringify({ items: [], next_offset: null }))));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Follow requests" })).toBeNull());
});

it("loads a new account immediately while the previous account's approval is pending", async () => {
  let finishOld!: (response: Response) => void;
  let finishNew!: (response: Response) => void;
  const request = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const isOther = new Headers(init?.headers).get("Authorization") === "Bearer other";
    if (init?.method === "POST") return new Promise<Response>(resolve => {
      if (isOther) finishNew = resolve;
      else finishOld = resolve;
    });
    return Response.json({ items: [isOther ? people[1] : people[0]], next_offset: null });
  });
  vi.stubGlobal("fetch", request);
  const view = render(<Harness />);
  fireEvent.click(await screen.findByRole("button", { name: "Approve Maya" }));
  view.rerender(<Harness owner="other" />);
  const approveLeo = await screen.findByRole("button", { name: "Approve Leo" });
  expect(approveLeo.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(approveLeo);
  await act(async () => finishOld(new Response(null, { status: 204 })));
  expect(approveLeo.getAttribute("aria-disabled")).toBe("true");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(approveLeo);
  expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2);
  await act(async () => finishNew(new Response(null, { status: 204 })));
  expect(changed).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Approve Leo" })).toBeNull();
});

it("does not let an old pagination request block a new account's requests", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const isOther = new Headers(init?.headers).get("Authorization") === "Bearer other";
    if (String(input).includes("offset=50")) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({ items: [isOther ? people[1] : people[0]], next_offset: isOther ? null : 50 });
  }));
  const view = render(<Harness />);
  fireEvent.click(await screen.findByRole("button", { name: "More requests" }));
  view.rerender(<Harness owner="other" />);
  const approve = await screen.findByRole("button", { name: "Approve Leo" });
  expect(approve.getAttribute("aria-disabled")).toBe("false");
  await act(async () => finish(Response.json({ items: [people[0]], next_offset: null })));
  expect(screen.queryByRole("button", { name: "Approve Maya" })).toBeNull();
  expect(screen.getByRole("img", { name: "1 pending follow request" })).toBeTruthy();
});
