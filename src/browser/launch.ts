import { chromium, type Browser, type LaunchOptions as PlaywrightLaunchOptions } from 'playwright'

export interface LaunchOptions {
  proxy?: string | null
  headed?: boolean
  userDataDir?: string
}

export async function launchChromium(options: LaunchOptions = {}): Promise<Browser> {
  const proxy = options.proxy?.trim() || null
  const launchOptions: PlaywrightLaunchOptions = {
    headless: !options.headed,
    proxy: proxy ? { server: proxy, bypass: '<-loopback>' } : undefined,
  }

  // Playwright only accepts a persistent profile through launchPersistentContext.
  if (options.userDataDir) {
    const context = await chromium.launchPersistentContext(options.userDataDir, launchOptions)
    const browser = context.browser()
    if (!browser) {
      await context.close()
      throw new Error('persistent Chromium context did not expose a browser instance')
    }
    return browser
  }

  return chromium.launch(launchOptions)
}
