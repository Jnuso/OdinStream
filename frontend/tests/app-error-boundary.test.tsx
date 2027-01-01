// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AppErrorBoundary from "../src/components/AppErrorBoundary";

const mode = vi.hoisted(() => ({ demo: false }));
vi.mock("../src/data/demoMode", async importOriginal => ({
  ...await importOriginal<typeof import("../src/data/demoMode")>(),
  get isDemo() { return mode.demo; },
}));

function BrokenPage(): never {
  throw new Error("Could not load the route");
}

afterEach(cleanup);

it.each([
  { demo: true, label: "Watch the tour", destination: "/tour.html" },
  { demo: false, label: "Try the demo", destination: "/?demo=1#/home" },
])("offers $label if a page fails to render", ({ demo, label, destination }) => {
  mode.demo = demo;
  render(<AppErrorBoundary><BrokenPage /></AppErrorBoundary>, { onCaughtError: () => {} });
  expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
  expect(screen.getByRole("link", { name: label }).getAttribute("href")).toBe(destination);
});
