// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PostList from "../src/components/ReviewList";
import type { Post } from "../src/data/social";

const post: Post = { id: "post", media_type: "movie", tmdb_id: 603, title_name: "The Matrix",
  poster_path: "/poster.jpg", release_date: "1999-03-31", rating: 4, review: "A classic.",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  author: { id: "me", display_name: "Me", handle: "me" } };
const props = { token: "token", viewerId: "me", posts: [post], empty: null,
  onOpenProfile: vi.fn(), onOpenTitle: vi.fn(), onEdit: vi.fn(), onDeleted: vi.fn() };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function openDelete() {
  fireEvent.click(screen.getByText("Review actions"));
  fireEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
  return screen.getByRole("dialog", { name: "Delete review" });
}

it("keeps a pending deletion open and prevents duplicate requests", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  render(<PostList {...props} />);
  const dialog = openDelete();
  const confirm = within(dialog).getByRole("button", { name: "Delete review" });
  confirm.focus();
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  fireEvent.click(screen.getByRole("button", { name: "Close Delete review" }));
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.getByRole("dialog", { name: "Delete review" })).toBeTruthy();
  expect(request).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(confirm);
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(props.onDeleted).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clears a previous deletion error when the confirmation is reopened", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Try later." }, { status: 503 })));
  render(<PostList {...props} />);
  fireEvent.click(within(openDelete()).getByRole("button", { name: "Delete review" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Keep review" }));
  openDelete();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("notifies persisted deletion without updating a closed screen", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const persisted = vi.fn();
  const view = render(<PostList {...props} onPersisted={persisted} />);
  fireEvent.click(within(openDelete()).getByRole("button", { name: "Delete review" }));
  view.unmount();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(persisted).toHaveBeenCalledOnce();
  expect(props.onDeleted).not.toHaveBeenCalled();
});
