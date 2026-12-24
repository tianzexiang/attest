import type { AttestResult } from '../types'

export function printResult(result: AttestResult, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }
  const stream = result.ok ? process.stdout : process.stderr
  const prefix = result.ok ? 'OK' : result.code
  stream.write(`[${prefix}] ${result.message}\n`)
  if (result.action?.command) {
    stream.write(`next: ${result.action.command}\n`)
  }
}
