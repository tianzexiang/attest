# EXAMPLE-001: Page opens

Use this file as the shape of every case. Keep one case per `##` heading and
give each a stable ID that the matching test title reuses.

- **Environment**: test
- **Preconditions**: signed in (`attest login --project <name> --env test`)

## Steps

1. Open `/`.
2. Wait for the page body.

## Expected

- The page body is visible.
- No error banner is shown.
