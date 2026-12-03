// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import FindPeople from "../src/components/FindPeople";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([false, true])("waits for confirmed follow status before offering another action (private: %s)", async privateProfile => {
  let finishRefresh!: (response: Response) => void;
  let reads = 0;
  const person = { id: "other", display_name: "Other", handle: "other", viewer_follows: false };
  vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method) return Promise.resolve(new Response(null, { status: 204 }));
    return ++reads === 1 ? Promise.resolve(Response.json({ items: [person] }))
      : new Promise<Response>(resolve => { finishRefresh = resolve; });
  }));
  const view = render(<FindPeople token="token" onOpenProfile={vi.fn()} onChange={vi.fn()} />);
  const details = view.container.querySelector("details")!;
  act(() => { details.open = true; fireEvent(details, new Event("toggle")); });
  fireEvent.click(await screen.findByRole("button", { name: "Follow Other" }));
  await waitFor(() => expect(reads).toBe(2));
  expect((screen.getByRole("button", { name: "Follow Other" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finishRefresh(Response.json({ items: [{ ...person, viewer_follows: !privateProfile, viewer_requested: privateProfile }] })));
  expect((await screen.findByRole("button", { name: privateProfile ? "Cancel request for Other" : "Unfollow Other" }) as HTMLButtonElement).disabled).toBe(false);
});

it("keeps stale follow actions disabled after a refresh failure and recovers on retry", async () => {
  const person = { id: "other", display_name: "Other", handle: "other", viewer_follows: false };
  let reads = 0;
  const request = vi.fn((_input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method) return Promise.resolve(new Response(null, { status: 204 }));
    reads += 1;
    return Promise.resolve(reads === 2 ? Response.json({}, { status: 503 })
      : Response.json({ items: [{ ...person, viewer_follows: reads > 2 }] }));
  });
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const view = render(<FindPeople token="token" onOpenProfile={vi.fn()} onChange={changed} />);
  const details = view.container.querySelector("details")!;
  act(() => { details.open = true; fireEvent(details, new Event("toggle")); });
  fireEvent.click(await screen.findByRole("button", { name: "Follow Other" }));
  await screen.findByRole("alert");
  expect((screen.getByRole("button", { name: "Follow Other" }) as HTMLButtonElement).disabled).toBe(true);
  expect(changed).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect((await screen.findByRole("button", { name: "Unfollow Other" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(request.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
});

it("submits a suggested follow only once before the busy state renders", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn((_input: RequestInfo | URL, options?: RequestInit) => options?.method
    ? new Promise<Response>(resolve => { finish = resolve; })
    : Promise.resolve(Response.json({ items: [{ id: "other", display_name: "Other", handle: "other", viewer_follows: false }] })));
  vi.stubGlobal("fetch", request);
  const changed = vi.fn();
  const view = render(<FindPeople token="token" onOpenProfile={vi.fn()} onChange={changed} />);
  const details = view.container.querySelector("details")!;
  act(() => { details.open = true; fireEvent(details, new Event("toggle")); });
  const follow = await screen.findByRole("button", { name: "Follow Other" });
  act(() => { follow.click(); follow.click(); });
  expect(request.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(changed).toHaveBeenCalledOnce();
});
