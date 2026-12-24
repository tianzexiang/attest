import type { AttestAction, AttestResult } from '../types'

export type AttestErrorCode =
  | 'INVALID_CONFIG'
  | 'WORKSPACE_NOT_FOUND'
  | 'WORKSPACE_CONFLICT'
  | 'LOGIN_REQUIRED'
  | 'LOGIN_EXPIRED'
  | 'PROXY_UNAVAILABLE'
  | 'ENV_MISMATCH'
  | 'NO_TESTS'
  | 'COMMAND_FAILED'
  | 'PROD_CONFIRMATION_REQUIRED'
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL_ERROR'

export class AttestError extends Error {
  constructor(
    readonly code: AttestErrorCode,
    message: string,
    readonly action?: AttestAction,
  ) {
    super(message)
    this.name = 'AttestError'
  }
}

export function ok<T>(data?: T, message = 'ok', code = 'OK'): AttestResult<T> {
  return { ok: true, code, message, data }
}

export function fail(
  code: AttestErrorCode,
  message: string,
  action?: AttestAction,
): AttestResult<never> {
  return { ok: false, code, message, action }
}

export function exitCodeFor(code: string): number {
  switch (code) {
    case 'OK':
    case 'TESTS_COMPLETED':
      return 0
    case 'TESTS_FAILED':
      return 1
    case 'LOGIN_REQUIRED':
    case 'LOGIN_EXPIRED':
      return 3
    case 'PROXY_UNAVAILABLE':
      return 4
    case 'COMMAND_FAILED':
    case 'INTERNAL_ERROR':
    case 'NOT_IMPLEMENTED':
      return 5
    default:
      return 2
  }
}

export function toResult(error: unknown): AttestResult<never> {
  if (error instanceof AttestError) {
    return fail(error.code, error.message, error.action)
  }
  const message = error instanceof Error ? error.message : String(error)
  return fail('INTERNAL_ERROR', message)
}
