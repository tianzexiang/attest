// @ts-nocheck -- template: typechecked inside a generated project, where `attest` is installed.
import type { E2EConfig } from 'e2e'
import { web } from '@e2e-dev/web'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createAttachProvider, createProxyProvider } from 'attest/testerarmy'

// Some OpenAI-compatible gateways are stricter than the OpenAI API:
// - they stream unless `stream` is explicitly false, while the AI SDK's
//   non-streaming call omits the field;
// - they reject `tool_choice: "required"`, which agent.act relies on.
// Normalize both on the way out so one config works across gateways.
const fetchModel: typeof fetch = async (input, init) => {
  if (init?.body && typeof init.body === 'string') {
    try {
      const body = JSON.parse(init.body)
      if (body && typeof body === 'object') {
        if (body.stream === undefined) {
          body.stream = false
        }
        for (const key of ['tool_choice', 'toolChoice']) {
          if (body[key] === 'required') {
            body[key] = 'auto'
          }
        }
        init = { ...init, body: JSON.stringify(body) }
      }
    } catch {
      // Non-JSON bodies pass through untouched.
    }
  }
  return fetch(input, init)
}

// `attest run` fills ATTEST_MODEL* from project.json's `model` block. With
// ATTEST_MODEL unset the agent fixture has no model and agent steps fail
// with MODEL_UNAVAILABLE; locator-based tests keep working.
const model = process.env.ATTEST_MODEL
  ? createOpenAICompatible({
      name: 'attest',
      baseURL: process.env.ATTEST_MODEL_BASE_URL!,
      apiKey: process.env.ATTEST_MODEL_API_KEY,
      fetch: fetchModel,
    })(process.env.ATTEST_MODEL)
  : undefined

// Two browser sources, one contract: hand back a CDP endpoint. ATTEST_CDP_ENDPOINT
// (from `attest run --cdp`) attaches to a browser that is already running and
// leaves it running; otherwise attest launches its own through the proxy.
const cdpEndpoint = process.env.ATTEST_CDP_ENDPOINT
const browser = cdpEndpoint
  ? createAttachProvider({ endpoint: cdpEndpoint })
  : createProxyProvider({
      // Empty means direct: `attest run` fills this from project.json.
      proxyUrl: process.env.ATTEST_PROXY_URL,
      headed: process.env.ATTEST_HEADED === '1',
    })

export default {
  projectId: '__PROJECT_NAME__',
  targets: [
    {
      name: 'web',
      engine: web({ browser }),
      app: {
        // The runner sets this from project.json when it invokes e2e.
        url: process.env.ATTEST_BASE_URL!,
      },
    },
  ],
  ...(model ? { agents: { default: { model } } } : {}),
} satisfies E2EConfig
