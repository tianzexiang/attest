# E2E guide

This project is managed by `attest`.

1. Read the cases in `cases/` (start with `EXAMPLE.md`).
2. Write one `*.e2e.ts` file per case group in `tests/`, reusing the case ID in
   the test title. `tests/_state.ts` restores the login state captured for the
   selected environment; `e2e.config.ts` reads `ATTEST_BASE_URL`, both set by
   the runner.
3. Capture login state when the environment needs it:
   `attest login --project <name> --env test`
4. Run the suite and parse the JSON summary:
   `attest run --project <name> --env test --json`
5. Screenshots: capture test evidence with `app.screenshot('<label>')` (copied
   into `screenshots/results/` by category on `attest run`) or `resultScreenshotPath`,
   and keep temporary debugging screenshots in `screenshots/tmp/` (`tmpScreenshotPath`).

`project.json` holds this project's URLs, proxy and login settings; edit it
before the first run if the generated values are placeholders.
