// @ts-nocheck -- template: typechecked inside a generated project, where `attest` is installed.
import { expect } from 'e2e'
import { beforeEach, test } from '@e2e-dev/web'
import { applyAttestState } from './_state'

// Restore the captured login state before every attempt.
beforeEach(async ({ browser }) => {
  await applyAttestState(browser)
})

test('EXAMPLE-001 page opens', async ({ app, browser }) => {
  await app.open('/')
  await expect(browser.locator('body')).toBeVisible()
  // Capture formal evidence via `await app.screenshot(...)` -> archived under `screenshots/results/`.
  // Put temporary debug shots in `tmpScreenshotPath(...)` -> `screenshots/tmp/`.
  await app.screenshot('page-opened')
})

// With a model configured (project.json's `model` block + the API key env
// var), the agent fixture drives flows in natural language:
// test('EXAMPLE-002 agent fills the login form', async ({ app, agent }) => {
//   await app.open('/login')
//   await agent.act('fill the account and password, then submit the form')
//   await agent.assert('the page shows the signed-in workspace')
// })
