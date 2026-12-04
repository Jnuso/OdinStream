# OdinStream performance baseline

From `frontend`, install the locked dependencies and run the baseline against the development deployment.

```sh
npm ci
npx playwright install chromium
npm run test:performance
```

Set `ODIN_CHROMIUM_PATH` to use an installed Chrome or Chromium executable. The runner defaults to the same development frontend and API health endpoint as the post-deploy smoke workflow. Use `--site` and `--health` to point it at a comparison or local deployment. Use `npm run test:performance -- --runs 1` for a quick check of the runner and `--timeout-ms` to adjust the startup limit.

## Run sequence

1. Start the clock, request API health, and open the site in Chromium. The initial request wakes the API if the host put it to sleep. API readiness is elapsed time to the first HTTP success with an `ok` health body. Home readiness is measured in the browser independently.
2. Complete the guest journey and write a report. Wait five minutes, then repeat the same journey in a fresh browser context.
3. Wait another five minutes and repeat in a third fresh context. Use the two revisit runs to compare performance with the server likely warm and browser storage and cache isolated.

The initial run records the server state it encounters. For a cold-start comparison, begin after the hosting environment has had time to idle and avoid health or homepage probes before the run. Fresh contexts isolate browser state. Server and CDN caches can persist between visits.

Each pass watches Home for the **Waking up the server…** notice and records `startup.coldStartSignal`. When the notice appears, the report marks it `observed` and records when it appeared, when it cleared, and how long it was visible. A completed pass without the notice reports `not-observed`. If Home or API readiness fails before there is a signal, it reports `inconclusive`. The app shows the notice after four seconds of loading, so prolonged API delays can also trigger it. Use the notice alongside API readiness and Home timings when comparing passes.

## Coverage and metrics

The guest journey covers Home, search and its category filters, movie details, changing the provider country, copying a title link, expanding cast, opening a cast member from the movie, using the actor biography and filmography controls, opening a TV season and episode review panel, returning through browser history, and visiting Library, Activity, Profile, Viewing stats and the account forms. It exercises sign-in prompts without requiring credentials. Signed-in interactions, account submissions and external sharing are outside this guest baseline. Conditional controls such as **Show more credits** appear as skipped when the selected data does not expose them.

Each action has named component milestones. A milestone is the first animation-frame observation where the expected component is rendered, including a successful image load for the main movie poster and actor portrait. Some milestones can be below the fold. **First** is the earliest milestone for the action, **last** is when all its required milestones are present, and **mean** averages those component times. On a timeout, the report retains each observed milestone and leaves the missing milestones and **last** empty.

The JSON in `frontend/output/playwright/performance-*.json` contains raw results, network request timing and status, all-run averages and revisit-only averages. Each summary also includes per-action sample counts and mean first, last and component times. Failed or skipped actions are excluded from averages. The overall component average weights every successful component observation equally. Use the individual component and action averages to compare regressions. Request totals use Chromium's network timings. Lazy assets can be requested later in the journey, and requests still in flight when the context closes have no completed timing. The runner writes the report after each pass and exits nonzero for failed required measurements.

For a before-and-after comparison, run the same commands against both deployments from the same machine and browser. Keep the wait, scenario and viewport fixed. Save both reports and check the recorded API revision and browser version before comparing the revisit averages.
