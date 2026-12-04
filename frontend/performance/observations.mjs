// Playwright serializes this function and polls it on animation frames in Chromium.
export function readMilestones({ id, milestones, hash, watchStartup = false }) {
  const record = (window.performanceBaseline ??= {})[id] ??= { readings: {} };
  if (hash && location.hash !== hash) return false;
  const observedAt = performance.timeOrigin + performance.now();
  const isVisible = element => element.getClientRects().length && getComputedStyle(element).visibility === "visible";

  if (watchStartup) {
    const wakeNotice = document.querySelector('[role="status"][aria-label="Waking up the server…"]');
    if (wakeNotice && isVisible(wakeNotice)) {
      record.wakeNotice ??= { shownAt: observedAt, clearedAt: null };
    } else if (record.wakeNotice) {
      record.wakeNotice.clearedAt ??= observedAt;
    }
  }

  const { readings } = record;
  for (const [label, selector] of milestones) {
    if (Object.hasOwn(readings, label)) continue;
    const visible = [...document.querySelectorAll(selector)].some(element =>
      isVisible(element) &&
      (!(element instanceof HTMLImageElement) || (element.complete && element.naturalWidth > 0)));
    if (visible) readings[label] = observedAt;
  }
  return Object.keys(readings).length === milestones.length;
}
