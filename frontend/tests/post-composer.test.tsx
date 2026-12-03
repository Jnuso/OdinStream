// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReviewComposer from "../src/components/ReviewComposer";

const title = { id: 603, media_type: "movie" as const, name: "The Matrix", poster_path: null, release_date: "1999-03-31", overview: "" };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("publishes the preselected title with a numeric half-star rating", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "post" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const saved = vi.fn();
  render(<ReviewComposer token="token" initialTitle={title} onClose={() => {}} onSaved={saved} />);
  expect(screen.getByText("The Matrix")).toBeTruthy();
  expect(screen.queryByLabelText("Search movies and shows")).toBeNull();
  const firstRating = screen.getByRole("radio", { name: "0.5 stars" });
  expect(screen.getAllByRole("radio").filter(radio => radio.tabIndex === 0)).toEqual([firstRating]);
  firstRating.focus();
  fireEvent.keyDown(firstRating, { key: "ArrowLeft" });
  const fullRating = screen.getByRole("radio", { name: "5 stars", checked: true });
  expect(document.activeElement).toBe(fullRating);
  fireEvent.keyDown(fullRating, { key: "ArrowUp" });
  const halfRating = screen.getByRole("radio", { name: "4.5 stars", checked: true });
  expect(document.activeElement).toBe(halfRating);
  expect(halfRating.tabIndex).toBe(0);
  fireEvent.change(screen.getByLabelText(/Your review/), { target: { value: " Still great. " } });
  fireEvent.click(screen.getByRole("button", { name: /Publish review/ }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(fetchMock.mock.calls[0][0]).toContain("/api/titles/movie/603/posts");
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ rating: 4.5, review: "Still great.", spoiler: false });
});

it("can change the preselected title without losing the review draft", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [{ ...title, id: 604, name: "Another movie" }] }))));
  render(<ReviewComposer token="token" initialTitle={title} onClose={() => {}} onSaved={() => {}} />);
  fireEvent.change(screen.getByLabelText(/Your review/), { target: { value: "My draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.change(screen.getByLabelText("Search movies and shows"), { target: { value: "Another" } });
  fireEvent.click(screen.getByRole("button", { name: "Search", exact: true }));
  fireEvent.click(await screen.findByRole("button", { name: /Another movie/ }));
  expect(screen.getByText("Another movie")).toBeTruthy();
  expect((screen.getByLabelText(/Your review/) as HTMLTextAreaElement).value).toBe("My draft");
});

it("searches on Enter without publishing the previously selected title", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  const saved = vi.fn();
  render(<ReviewComposer token="token" initialTitle={title} onClose={() => {}} onSaved={saved} />);
  fireEvent.click(screen.getByRole("radio", { name: "4 stars" }));
  fireEvent.change(screen.getByLabelText(/Your review/), { target: { value: "My draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  const search = screen.getByLabelText("Search movies and shows");
  fireEvent.change(search, { target: { value: "Another" } });
  act(() => {
    expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
    fireEvent.keyDown(search, { key: "Enter" });
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toContain("/api/catalog/search?query=Another");
  await act(async () => finish(Response.json({ items: [{ ...title, id: 604, name: "Another movie" }] })));
  expect(screen.getByRole("button", { name: /Another movie/ })).toBeTruthy();
  expect((screen.getByLabelText(/Your review/) as HTMLTextAreaElement).value).toBe("My draft");
  expect(saved).not.toHaveBeenCalled();
});

it("keeps the draft available if publishing fails", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Please try again." }), { status: 503 })));
  const saved = vi.fn();
  render(<ReviewComposer token="token" initialTitle={title} onClose={() => {}} onSaved={saved} />);
  fireEvent.click(screen.getByRole("radio", { name: "4 stars" }));
  fireEvent.change(screen.getByLabelText(/Your review/), { target: { value: "My draft" } });
  fireEvent.click(screen.getByRole("button", { name: /Publish review/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("try again");
  expect((screen.getByLabelText(/Your review/) as HTMLTextAreaElement).value).toBe("My draft");
  expect(saved).not.toHaveBeenCalled();
});

it("keeps the pending draft open and submits it only once", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  const close = vi.fn();
  const saved = vi.fn();
  render(<ReviewComposer token="token" initialTitle={title} onClose={close} onSaved={saved} />);
  fireEvent.click(screen.getByRole("radio", { name: "4 stars" }));
  fireEvent.change(screen.getByLabelText(/Your review/), { target: { value: "Keep this spoiler choice." } });
  const spoiler = screen.getByRole("checkbox", { name: /This review contains spoilers/ }) as HTMLInputElement;
  fireEvent.click(spoiler);
  const publish = screen.getByRole("button", { name: /Publish review/ });
  publish.focus();
  const form = publish.closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  fireEvent.click(screen.getByRole("button", { name: "Close Write review" }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(close).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(publish);
  expect(publish.getAttribute("aria-disabled")).toBe("true");
  expect((screen.getByLabelText(/Your review/) as HTMLTextAreaElement).disabled).toBe(true);
  expect(spoiler.disabled).toBe(true);
  spoiler.click();
  expect(spoiler.checked).toBe(true);
  await act(async () => finish(Response.json({ id: "created" }, { status: 201 })));
  expect(saved).toHaveBeenCalledOnce();
});

it("ignores a completed publish after its composer was unmounted", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const saved = vi.fn();
  const view = render(<ReviewComposer token="token" initialTitle={title} onClose={vi.fn()} onSaved={saved} />);
  fireEvent.click(screen.getByRole("radio", { name: "4 stars" }));
  fireEvent.click(screen.getByRole("button", { name: /Publish review/ }));
  view.unmount();
  await act(async () => finish(Response.json({ id: "created" }, { status: 201 })));
  expect(saved).not.toHaveBeenCalled();
});


it.each([false, true])("focuses the first missing post field (title selected: %s)", async hasTitle => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<ReviewComposer token="token" initialTitle={hasTitle ? title : null} onClose={() => {}} onSaved={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Publish review/ }));
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain(hasTitle ? "Choose a rating" : "Choose a title");
  const field = hasTitle ? screen.getByRole("radiogroup", { name: "Your rating" })
    : screen.getByLabelText("Search movies and shows");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(field.getAttribute("aria-describedby")).toBe(alert.id);
  expect(document.activeElement).toBe(hasTitle ? screen.getByRole("radio", { name: "0.5 stars" }) : field);
  expect(request).not.toHaveBeenCalled();
});
