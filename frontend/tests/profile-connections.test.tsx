// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProfileConnections from "../src/components/ProfileConnections";

const sam = { user_id: "sam", display_name: "Sam", handle: "sam" };
const jordan = { user_id: "jordan", display_name: "Jordan", handle: "jordan" };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps pagination focus through loading and the final page", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn().mockResolvedValueOnce(Response.json({ items: [sam], next_offset: 30 }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  render(<ProfileConnections token="token" profileId="me" direction="followers" onClose={vi.fn()} onOpenProfile={vi.fn()} />);
  const more = await screen.findByRole("button", { name: "Load more" });
  more.focus();
  fireEvent.click(more);
  expect(more.isConnected).toBe(true);
  expect(document.activeElement).toBe(more);
  expect(more.getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish(Response.json({ items: [jordan], next_offset: null })));
  expect(await screen.findByRole("button", { name: "All accounts loaded" })).toBe(more);
  expect(document.activeElement).toBe(more);
  fireEvent.click(more);
  expect(request).toHaveBeenCalledTimes(2);
});

it("retains visible accounts and retries the failed page without losing focus", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn().mockResolvedValueOnce(Response.json({ items: [sam], next_offset: 30 }))
    .mockResolvedValueOnce(Response.json({ message: "Please retry." }, { status: 503 }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  render(<ProfileConnections token="token" profileId="me" direction="following" onClose={vi.fn()} onOpenProfile={vi.fn()} />);
  const more = await screen.findByRole("button", { name: "Load more" });
  more.focus();
  fireEvent.click(more);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(retry).toBe(more);
  expect(screen.getByRole("button", { name: /Sam @sam/ })).toBeTruthy();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(retry);
  await act(async () => finish(Response.json({ items: [jordan], next_offset: null })));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "All accounts loaded" }));
  expect(request.mock.calls.map(([url]) => new URL(String(url), "http://localhost").searchParams.get("offset")))
    .toEqual(["0", "30", "30"]);
});
