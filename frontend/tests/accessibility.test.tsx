// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AppShell from "../src/components/AppShell";
import Modal from "../src/components/Modal";
import { ProfileSafetyActions } from "../src/components/ProfileSafety";
import Setup from "../src/components/Setup";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
    this.querySelector("button")?.focus();
  };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function checkAccessibility(element: HTMLElement) {
  const results = await axe.run(element, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    // Chromium covers rendered contrast and canvas-based label matching.
    rules: { "color-contrast": { enabled: false }, "label-content-name-mismatch": { enabled: false } },
  });
  expect(results.violations.map(({ id, nodes }) => ({ id, selectors: nodes.map(node => node.target) }))).toEqual([]);
}

it("has labelled navigation, search, and main content", async () => {
  const view = render(<AppShell page="home" query="" signedIn={false} me={null} requestCount={0} hasMore={false}
    unseenShares={0} onNavigate={() => {}} onSearch={() => {}} onProfile={() => {}} onSettings={() => {}} onSignOut={() => {}}>
    <h1>Home</h1>
  </AppShell>);
  expect(screen.getByRole("link", { name: "OdinStream" }).getAttribute("href")).toBe("#/home");
  expect(screen.getByRole("navigation", { name: "Main navigation" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Skip to content" }));
  expect(document.activeElement).toBe(screen.getByRole("main"));
  await checkAccessibility(view.container);
});

it("gives the setup form labelled profile and privacy fields", async () => {
  const view = render(<Setup token="fixture" onComplete={() => {}} onSignOut={() => {}} />);
  await checkAccessibility(view.container);
});

it("gives the block confirmation an accessible name and labelled actions", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
  const view = render(<ProfileSafetyActions token="fixture" profileId="other" name="Other Viewer"
    onChanged={vi.fn()} onBlocked={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("More profile actions"));
  await screen.findByRole("button", { name: "Mute" });
  const opener = screen.getByRole("button", { name: "Block", exact: true });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Block profile" });
  expect(screen.getByRole("heading", { name: "Block Other Viewer?" })).toBeTruthy();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  await checkAccessibility(dialog);
  fireEvent.click(cancel);
  expect(view.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("includes visible avatar initials and the follow request count in the menu name", async () => {
  const view = render(<AppShell page="library" query="" signedIn requestCount={2} hasMore unseenShares={0}
    me={{ id: "viewer", display_name: "Demo Viewer", handle: "demo", bio: "", post_count: 0,
      follower_count: 0, following_count: 0, viewer_follows: false, visibility: "public" }}
    onNavigate={() => {}} onSearch={() => {}} onProfile={() => {}} onSettings={() => {}} onSignOut={() => {}}>
    <h1>My Library</h1>
  </AppShell>);
  expect(screen.getByLabelText("DV, Profile menu, 2+ pending follow requests")).toBeTruthy();
  await checkAccessibility(view.container);
});

it("wraps Tab in both directions, handles cancel, and restores focus", async () => {
  const opener = document.createElement("button");
  document.body.appendChild(opener);
  opener.focus();
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as DOMRectList);

  function Confirmation() {
    const [open, setOpen] = useState(true);
    return open && <Modal label="Confirm choice" onClose={() => setOpen(false)}>
      <h2>Confirm choice</h2><button type="button">Confirm</button>
    </Modal>;
  }

  const view = render(<Confirmation />);
  try {
    const dialog = screen.getByRole("dialog", { name: "Confirm choice" });
    const close = screen.getByRole("button", { name: "Close Confirm choice" });
    const confirm = screen.getByRole("button", { name: "Confirm", exact: true });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(confirm, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    await checkAccessibility(dialog);
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  } finally {
    view.unmount();
    opener.remove();
  }
});
