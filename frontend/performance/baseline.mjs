import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { readMilestones } from "./observations.mjs";
import { exerciseSite } from "./scenarios.mjs";

const { values: options } = parseArgs({
  options: {
    site: { type: "string", default: "https://odinstreamtest.onrender.com" },
    health: { type: "string", default: "https://odinstream-api-test.onrender.com/health" },
    runs: { type: "string", default: "3" },
    "wait-ms": { type: "string", default: "300000" },
    "timeout-ms": { type: "string", default: "120000" },
  },
});

function integer(name, minimum, maximum) {
  const value = Number(options[name]);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`--${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

const runCount = integer("runs", 1, 10);
const waitMs = integer("wait-ms", 0, 3_600_000);
const startupTimeout = integer("timeout-ms", 1_000, 600_000);
const site = new URL(options.site).origin;
const health = new URL(options.health);
const now = () => performance.timeOrigin + performance.now();
const round = value => Math.round(value * 10) / 10;
const duration = (end, start) => round(Math.max(0, end - start));
const mean = samples => samples.length ? round(samples.reduce((total, ms) => total + ms, 0) / samples.length) : null;

async function checkHealth(started) {
  const attempts = [];
  const deadline = started + startupTimeout;
  while (now() < deadline) {
    const attemptStart = now();
    try {
      const response = await fetch(health, {
        cache: "no-store", signal: AbortSignal.timeout(Math.ceil(deadline - attemptStart)),
      });
      const data = await response.json().catch(() => null);
      attempts.push({ status: response.status, elapsedMs: duration(now(), attemptStart) });
      if (response.ok && data?.status === "ok") {
        return { readyMs: duration(now(), started), revision: response.headers.get("x-odinstream-revision"), attempts };
      }
    } catch (error) {
      attempts.push({ error: error.name, elapsedMs: duration(now(), attemptStart) });
    }
    const remaining = deadline - now();
    if (remaining > 0) await delay(Math.min(2_000, remaining));
  }
  return { readyMs: null, revision: null, attempts };
}

function classifyStartup(home, readyMs, started) {
  const notice = home?.wakeNotice;
  return {
    coldStartSignal: notice ? "observed" : home?.status === "passed" && readyMs !== null ? "not-observed" : "inconclusive",
    wakeNotice: notice ? {
      shownMs: duration(notice.shownAt, started),
      clearedMs: notice.clearedAt === null ? null : duration(notice.clearedAt, started),
      visibleMs: notice.clearedAt === null ? null : duration(notice.clearedAt, notice.shownAt),
    } : null,
  };
}

function observeRequests(page) {
  const requests = new Map();
  let step = null;
  page.on("request", request => {
    const url = new URL(request.url());
    if (!["http:", "https:"].includes(url.protocol)) return;
    requests.set(request, { step, url: url.origin + url.pathname, method: request.method(), type: request.resourceType() });
  });
  page.on("response", response => {
    const record = requests.get(response.request());
    if (record) record.status = response.status();
  });
  page.on("requestfinished", request => {
    const record = requests.get(request);
    if (!record) return;
    const { requestStart, responseStart, responseEnd } = request.timing();
    record.ttfbMs = requestStart >= 0 && responseStart >= requestStart ? round(responseStart - requestStart) : null;
    record.totalMs = responseEnd >= 0 ? round(responseEnd) : null;
  });
  page.on("requestfailed", request => {
    const record = requests.get(request);
    if (record) record.error = request.failure()?.errorText;
  });
  return {
    setStep: value => { step = value; },
    records: () => [...requests.values()],
  };
}

async function run(browser, number) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const network = observeRequests(page);
  const steps = [];
  let startup;
  let home;
  let failure;
  const started = now();
  const healthCheck = checkHealth(started);

  async function measure(name, action, milestones, { hash, timeout = 20_000, ifAvailable } = {}) {
    const step = { name, status: "passed" };
    steps.push(step);
    if (ifAvailable && await ifAvailable.count() === 0) {
      step.status = "skipped";
      step.reason = "Control is unavailable for this data.";
      return;
    }
    const id = steps.length;
    network.setStep(name);
    const watchStartup = id === 1 && name === "Open Home";
    const start = watchStartup ? started : now();
    // Register the wait before dispatching the action so fast SPA changes can be measured.
    const observation = page.waitForFunction(readMilestones, { id, milestones, hash, watchStartup }, { timeout })
      .then(handle => handle.dispose(), error => { step.error ??= error.message.split("\n")[0]; });
    try {
      await action();
    } catch (error) {
      step.error = error.message.split("\n")[0];
    }
    await observation;
    const { readings = {}, wakeNotice } = await page.evaluate(key => window.performanceBaseline?.[key] ?? {}, id);
    step.componentsMs = Object.fromEntries(milestones.map(([label]) =>
      [label, readings[label] === undefined ? null : duration(readings[label], start)]));
    const samples = Object.values(step.componentsMs).filter(ms => ms !== null);
    step.firstMs = samples.length ? Math.min(...samples) : null;
    step.lastMs = samples.length === milestones.length ? Math.max(...samples) : null;
    step.meanMs = mean(samples);
    if (step.error || step.lastMs === null) step.status = "failed";
    if (watchStartup) home = { status: step.status, wakeNotice };
    console.log(`  ${step.name}: ${step.status}, first ${step.firstMs ?? "—"} ms, last ${step.lastMs ?? "—"} ms`);
    network.setStep(null);
  }

  try {
    await exerciseSite(page, site, measure, startupTimeout);
  } catch (error) {
    failure = error.message.split("\n")[0];
  } finally {
    startup = await healthCheck;
    await context.close();
  }
  Object.assign(startup, classifyStartup(home, startup.readyMs, started));
  console.log(`  API readiness: ${startup.readyMs ?? "timed out"} ms`);
  console.log(`  Cold-start signal: ${startup.coldStartSignal}${startup.wakeNotice ? ` (shown at ${startup.wakeNotice.shownMs} ms, visible for ${startup.wakeNotice.visibleMs ?? "at least until Home timed out"}${startup.wakeNotice.visibleMs === null ? "" : " ms"})` : ""}`);
  return { number, phase: number === 1 ? "initial" : "revisit", startup, steps, requests: network.records(), failure };
}

function summarize(runs) {
  const byAction = new Map();
  const allComponents = [];
  for (const step of runs.flatMap(run => run.steps)) {
    if (step.status !== "passed") continue;
    const rows = byAction.get(step.name) ?? [];
    rows.push(step);
    byAction.set(step.name, rows);
    allComponents.push(...Object.values(step.componentsMs));
  }
  return {
    meanApiReadyMs: mean(runs.map(run => run.startup.readyMs).filter(ms => ms !== null)),
    meanComponentMs: mean(allComponents),
    componentSamples: allComponents.length,
    actions: Object.fromEntries([...byAction].map(([name, rows]) => [name, {
      samples: rows.length,
      meanFirstMs: mean(rows.map(row => row.firstMs)),
      meanLastMs: mean(rows.map(row => row.lastMs)),
      componentsMeanMs: Object.fromEntries(Object.keys(rows[0].componentsMs).map(label =>
        [label, mean(rows.map(row => row.componentsMs[label]))])),
    }])),
  };
}

const startedAt = new Date().toISOString();
const outputDir = resolve("output", "playwright");
const output = resolve(outputDir, `performance-${startedAt.replaceAll(":", "-")}.json`);
const runnerRevision = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim() || null;
const browser = await chromium.launch({ executablePath: process.env.ODIN_CHROMIUM_PATH || undefined });
const report = { startedAt, site, health: health.origin + health.pathname, waitMs, runnerRevision, chromium: browser.version(), runs: [] };
try {
  for (let number = 1; number <= runCount; number += 1) {
    if (number > 1) {
      console.log(`Waiting ${waitMs / 1000}s before run ${number}…`);
      await delay(waitMs);
    }
    console.log(`Run ${number}/${runCount}`);
    report.runs.push(await run(browser, number));
    report.summary = { all: summarize(report.runs), revisits: summarize(report.runs.slice(1)) };
    await mkdir(outputDir, { recursive: true });
    await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  }
} finally {
  await browser.close();
}
console.log(`Report: ${output}`);
if (report.runs.some(run => run.startup.readyMs === null || run.failure || run.steps.some(step => step.status === "failed"))) {
  process.exitCode = 1;
}
