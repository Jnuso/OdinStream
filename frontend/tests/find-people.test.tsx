// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import FindPeople from "../src/components/FindPeople";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
