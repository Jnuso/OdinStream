// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Setup from "../src/components/Setup";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function next() {
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("account setup", () => {
  it("keeps the signup shortlist small and saves a service found by searching", async () => {
    const popular = ["Netflix", "Amazon Prime Video", "Disney+", "Hulu", "Max", "Apple TV+",
      "Paramount Plus Essential", "Peacock Premium", "Starz", "Crunchyroll", "AMC+", "Discovery +",
      "MGM Plus", "BritBox", "Shudder"];
    const request = vi.fn(async (path: string, _options: RequestInit) => {
      const url = new URL(path, "http://localhost");
      if (url.pathname.endsWith("/streaming-services/popular")) return Response.json({ items: popular });
      if (url.searchParams.get("q") === "criterion") return Response.json({ items: ["Criterion Channel"] });
      return Response.json({ setup_complete: true });
    });
    vi.stubGlobal("fetch", request);
    const complete = vi.fn();
    render(<Setup token="token" onComplete={complete} onSignOut={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Username (required)"), { target: { value: "Viewer" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
    next();
    await screen.findByRole("checkbox", { name: "STARZ" });
    expect(within(screen.getByRole("group", { name: "Popular services" })).getAllByRole("checkbox")).toHaveLength(15);
    expect(screen.queryByRole("checkbox", { name: "Criterion Channel" })).toBeNull();

    const input = screen.getByRole("searchbox", { name: "Search streaming services" });
    fireEvent.change(input, { target: { value: "criterion" } });
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Criterion Channel" }));
    fireEvent.change(input, { target: { value: "criterion " } });
    expect((screen.getByRole("checkbox", { name: "Criterion Channel" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(input, { target: { value: "" } });
    expect((within(screen.getByRole("group", { name: "Other selected services" }))
      .getByRole("checkbox", { name: "Criterion Channel" }) as HTMLInputElement).checked).toBe(true);
    expect(request.mock.calls.some(([url]) => url.includes("view=directory"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Finish setup now" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    const save = request.mock.calls.find(([, init]) => init.method === "PUT");
    expect(JSON.parse(String(save?.[1].body)).streaming_services).toEqual(["Criterion Channel"]);
  });

  it.each([200, 503])("ignores a setup response after leaving onboarding (HTTP %s)", async status => {
    let finish!: (response: Response) => void;
    const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal("fetch", request);
    const complete = vi.fn();
    const view = render(<Setup token="old-token" onComplete={complete} onSignOut={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Username (required)"), { target: { value: "FirstViewer" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
    fireEvent.click(screen.getByRole("button", { name: "Finish setup now" }));
    view.unmount();
    await act(async () => finish(Response.json({ setup_complete: true }, { status })));
    expect(complete).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  });

  it("can finish after choosing a valid username and privacy", async () => {
    const fetchMock = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ setup_complete: true }));
    vi.stubGlobal("fetch", fetchMock);
    const complete = vi.fn();
    render(<Setup token="token" onComplete={complete} onSignOut={() => {}} />);
    fireEvent.change(screen.getByLabelText("Username (required)"), { target: { value: "Viewer" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
    fireEvent.click(screen.getByRole("button", { name: "Finish setup now" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      username: "Viewer", visibility: "private", favorite_genres: [], streaming_services: [],
      favorite_titles: [], favorite_people: [],
    });
  });

  it("requires a username and privacy, then saves optional choices with capitalization", async () => {
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) =>
      new Response(JSON.stringify({ setup_complete: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const complete = vi.fn();
    render(<Setup token="token" onComplete={complete} onSignOut={() => {}} />);
    const username = screen.getByLabelText("Username (required)") as HTMLInputElement;
    const form = username.closest("form")!;
    expect(form.checkValidity()).toBe(false);
    fireEvent.change(username, { target: { value: "Jack" } });
    expect(form.checkValidity()).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
    expect(form.checkValidity()).toBe(true);
    next();
    expect(screen.getByRole("heading", { name: "Your streaming services" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Netflix"));
    expect(screen.queryByLabelText("Comedy")).toBeNull();
    next();
    expect(screen.getByRole("heading", { name: "Your favorite genres" })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, options]) => options.method === "PUT")).toBe(false);
    fireEvent.click(screen.getByLabelText(/Comedy/));
    next();
    expect(screen.getByRole("heading", { name: "Your favorite movies and shows" })).toBeTruthy();
    next();
    expect(screen.getByRole("heading", { name: "Your favorite cast & crew" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    const save = fetchMock.mock.calls.find(([, options]) => options.method === "PUT");
    expect(JSON.parse(save?.[1].body as string)).toEqual({
      username: "Jack", visibility: "private", favorite_genres: ["Comedy"], streaming_services: ["Netflix"],
      favorite_titles: [], favorite_people: [],
    });
  });

  it("displays a taken username and leaves setup open", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: "duplicate_handle", message: "That username is already taken.",
    }), { status: 409 })));
    const complete = vi.fn();
    render(<Setup token="token" onComplete={complete} onSignOut={() => {}} />);
    fireEvent.change(screen.getByLabelText("Username (required)"), { target: { value: "jack" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Public/ }));
    next();
    next();
    fireEvent.click(screen.getByLabelText(/Comedy/));
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already taken");
    expect(screen.getByLabelText("Username (required)")).toBeTruthy();
    next();
    next();
    expect((screen.getByLabelText(/Comedy/) as HTMLInputElement).checked).toBe(true);
    expect(complete).not.toHaveBeenCalled();
  });

  it("keeps more than three favorites, distinguishes movies from shows, and supports removal", async () => {
    const fetchMock = vi.fn(async (path: string, _options: RequestInit) => {
      if (path.includes("/people/search")) return Response.json({ items: [{ id: 1, name: "A Director" }] });
      if (path.includes("/catalog/search")) return Response.json({
        items: [
          { id: 1, name: "Shared name", media_type: "movie" },
          { id: 1, name: "Shared name", media_type: "tv" },
          { id: 2, name: "Another film", media_type: "movie" },
          { id: 3, name: "A third film", media_type: "movie" },
        ],
      });
      return Response.json({ setup_complete: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const complete = vi.fn();
    render(<Setup token="token" onComplete={complete} onSignOut={() => {}} />);
    fireEvent.change(screen.getByLabelText("Username (required)"), { target: { value: "Jack" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
    next();
    next();
    next();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "film" } });
    for (const button of await screen.findAllByRole("button", { name: /^Add / })) fireEvent.click(button);
    next();
    expect(screen.queryByLabelText("Title")).toBeNull();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "director" } });
    fireEvent.click(await screen.findByRole("button", { name: "Add A Director" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: /Remove A third film/ }));
    next();
    expect(screen.getByRole("button", { name: "Remove A Director" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    const body = JSON.parse(fetchMock.mock.calls.find(([path]) => path.endsWith("/api/me/setup"))![1].body as string);
    expect(body.favorite_titles).toEqual([{ media_type: "movie", id: 1 }, { media_type: "tv", id: 1 }, { media_type: "movie", id: 2 }]);
    expect(body.favorite_people).toEqual([1]);
  });

  it("can skip personalization after a search failure and recover from a completed save", async () => {
    const fetchMock = vi.fn(async (path: string, _options: RequestInit) => path.includes("/catalog/")
      ? Response.json({ message: "Search unavailable." }, { status: 503 })
      : Response.json({ error: "setup_already_complete" }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const complete = vi.fn();
    render(<Setup token="token" onComplete={complete} onSignOut={() => {}} />);
    fireEvent.change(screen.getByLabelText("Username (required)"), { target: { value: "Jack" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Private/ }));
    next();
    next();
    fireEvent.click(screen.getByLabelText(/Comedy/));
    next();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "film" } });
    expect((await screen.findByRole("alert")).textContent).toContain("Search unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(complete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    const body = JSON.parse(fetchMock.mock.calls.at(-1)![1].body as string);
    expect(body.favorite_genres).toEqual(["Comedy"]);
    expect(body.favorite_titles).toEqual([]);
  });
});
