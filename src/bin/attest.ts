#!/usr/bin/env node
import { main } from '../cli'

try {
  const code = await main(process.argv.slice(2))
  process.exit(code)
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`attest: ${message}\n`)
  process.exit(5)
}
