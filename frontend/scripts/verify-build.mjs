import { readFileSync, statSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);

// Check the files that a fresh browser is told to load. A successful bundle can
// still reference a removed chunk when changing multi-entry splitting rules.
function inspect(entry) {
  const html = readFileSync(new URL(entry, dist), "utf8");
  const files = new Set();
  for (const [, path] of html.matchAll(/(?:href|src|poster)="\/(?!\/)([^"#?]+)/g)) {
    files.add(path);
  }
  let bytes = 0;
  for (const path of files) {
    const { size } = statSync(new URL(path, dist));
    if (!size) throw new Error(`Empty asset in ${entry}: ${path}`);
    if (path.endsWith(".js")) bytes += size;
  }
  if (!bytes) throw new Error(`No initial JavaScript in ${entry}`);
  console.log(`${entry} — ${bytes} initial JavaScript bytes (uncompressed)`);
  return files;
}

const app = inspect("index.html");
if (!app.has("tour.html")) throw new Error("Keep a link to the standalone tour in the initial HTML.");
const tour = inspect("tour.html");
if (!tour.has("walkthrough.mp4") || !tour.has("tour.webp")) {
  throw new Error("The tour needs its recording and preview image.");
}
if ([...tour].some(path => /^assets\/(react|supabase)-.*\.js$/.test(path))) {
  throw new Error("The standalone tour should not load the application or authentication client.");
}
