// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PostCard from "../src/components/ReviewCard";
import PostComposer from "../src/components/ReviewComposer";
import type { Post } from "../src/data/social";

const title = { id: 603, media_type: "movie" as const, name: "The Matrix", poster_path: "/p.jpg", release_date: "1999-03-31", overview: "" };
const post: Post = {
  id: "post-1", media_type: "movie", tmdb_id: 603, title_name: "The Matrix", poster_path: "/p.jpg",
  release_date: "1999-03-31", rating: 5, review: "Neo is the One.", spoiler: true,
  created_at: "2026-11-30T12:00:00Z", updated_at: "2026-11-30T12:00:00Z",
  author: { id: "author", display_name: "Ada", handle: "ada" },
};
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function card(props: Partial<Parameters<typeof PostCard>[0]> = {}) {
  return render(<PostCard post={post} isOwn={false} onOpenProfile={vi.fn()} onOpenTitle={vi.fn()}
    onEdit={vi.fn()} onDelete={vi.fn()} {...props} />);
}

it.each([false, true])("hides spoiler reviews from other readers until revealed (compact: %s)", compact => {
  card({ compact });
  expect(screen.queryByText("Neo is the One.")).toBeNull();
  expect(screen.getByText("This review contains spoilers.")).toBeTruthy();
  expect(screen.getByLabelText("5 out of 5 stars")).toBeTruthy();
  const reveal = screen.getByRole("button", { name: "Reveal spoiler review by Ada" });
  reveal.focus();
  fireEvent.click(reveal);
  expect(screen.getByText("Neo is the One.")).toBeTruthy();
  expect(screen.getByText("Spoilers")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByText("Neo is the One."));
});

it("does not pull focus back when the reader moves away during a spoiler reveal", () => {
  render(<><PostCard post={post} isOwn={false} onOpenProfile={vi.fn()} onOpenTitle={vi.fn()}
    onEdit={vi.fn()} onDelete={vi.fn()} /><button>Other action</button></>);
  const reveal = screen.getByRole("button", { name: "Reveal spoiler review by Ada" });
  const other = screen.getByRole("button", { name: "Other action" });
  reveal.focus();
  act(() => { reveal.click(); other.focus(); });
  expect(screen.getByText("Neo is the One.")).toBeTruthy();
  expect(document.activeElement).toBe(other);
});

it("shows the author's own spoiler review with a label", () => {
  card({ isOwn: true });
  expect(screen.getByText("Neo is the One.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Reveal spoiler/ })).toBeNull();
});

it("shows reviews without the spoiler mark normally", () => {
  card({ post: { ...post, spoiler: false } });
  expect(screen.getByText("Neo is the One.")).toBeTruthy();
  expect(screen.queryByText("Spoilers")).toBeNull();
});

it("sends the spoiler mark and only enables it once there is review text", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "post" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const saved = vi.fn();
  render(<PostComposer token="token" initialTitle={title} onClose={() => {}} onSaved={saved} />);
  const box = screen.getByLabelText(/This review contains spoilers/) as HTMLInputElement;
  expect(box.disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "5 stars" }));
  fireEvent.change(screen.getByLabelText(/Your review/), { target: { value: "Neo is the One." } });
  expect(box.disabled).toBe(false);
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("button", { name: /Publish post/ }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ rating: 5, review: "Neo is the One.", spoiler: true });
});

it("keeps the existing spoiler mark when editing", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(post)));
  vi.stubGlobal("fetch", fetchMock);
  render(<PostComposer token="token" post={post} onClose={() => {}} onSaved={vi.fn()} />);
  expect((screen.getByLabelText(/This review contains spoilers/) as HTMLInputElement).checked).toBe(true);
});
