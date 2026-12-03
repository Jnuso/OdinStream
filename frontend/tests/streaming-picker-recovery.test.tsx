// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const [key, descriptor] of [["showModal", originalShow], ["close", originalClose]] as const) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, key);
  }
});

it.each(["catalog", "search"])("keeps keyboard focus available after retrying service %s", async mode => {
  vi.resetModules();
  const { default: Picker } = await import("../src/components/StreamingServicePicker");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
  let reads = 0;
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/popular")) return Promise.resolve(Response.json({ items: ["Netflix"] }));
    if (++reads === 1) return Promise.resolve(Response.json({ message: "Try later" }, { status: 503 }));
    return new Promise<Response>(resolve => { finish = resolve; });
  }));
  render(<Picker selected={[]} onChange={vi.fn()} />);
  if (mode === "catalog") fireEvent.click(screen.getByRole("button", { name: "View full catalog" }));
  const region = mode === "catalog" ? within(screen.getByRole("dialog")) : screen;
  const search = region.getByRole("searchbox", { name: "Search streaming services" });
  if (mode === "search") fireEvent.change(search, { target: { value: "mubi" } });
  const retry = await region.findByRole("button", { name: mode === "catalog" ? "Retry catalog" : "Retry search" });
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(search);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  await act(async () => finish(Response.json({ items: ["MUBI"] })));
  expect(await region.findByRole("checkbox", { name: "MUBI" })).toBeTruthy();
  expect(document.activeElement).toBe(search);
});
