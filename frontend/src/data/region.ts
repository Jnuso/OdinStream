import { isDemo } from "./demoMode";

// The viewer's chosen country for "Where to watch". Stored per browser so visitors can use it too.
export const DEFAULT_REGION = "US";
const STORAGE_KEY = "odinstream.watchRegion";
const REGION = /^[A-Z]{2}$/;

export function savedRegion(): string {
  if (isDemo) return DEFAULT_REGION;
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value && REGION.test(value) ? value : DEFAULT_REGION;
  } catch {
    return DEFAULT_REGION;
  }
}

export function saveRegion(region: string) {
  if (isDemo) return;
  try {
    if (REGION.test(region)) window.localStorage.setItem(STORAGE_KEY, region);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the choice then lasts for this page only.
  }
}

let displayNames: Intl.DisplayNames | null | undefined;
export function countryName(region: string): string {
  if (displayNames === undefined) {
    try { displayNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch { displayNames = null; }
  }
  try {
    return displayNames?.of(region) ?? region;
  } catch {
    return region;
  }
}

export function regionOptions(available: string[], selected: string): { code: string; name: string }[] {
  return [...new Set([...available, selected, DEFAULT_REGION])]
    .filter(code => REGION.test(code))
    .map(code => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
