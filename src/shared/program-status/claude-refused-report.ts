import type { ProgramStatusReport } from './protocol'

const SIGN_OUT_LOCAL = new Set([
  'not logged in · please run /login',
  'login expired · please run /login',
  'oauth token revoked · please run /login',
  'login reached its time limit · please run /login'
])

const SIGN_OUT_API = new Set([
  'api error: 401 invalid authentication credentials',
  'api error: 401 oauth token has expired',
  'api error: 403 oauth token has been revoked',
  'api error: 403 oauth access token has been revoked',
  'api error: 403 account is no longer a member of the organization',
  'api error: 403 account is no longer a member of the organization associated with this token',
  'api error: 403 this organization has been disabled'
])

export function normalizeClaudeTerminalError(message: string): string {
  return message.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase()
}

/** Whether a terminal Claude's error, normalized, says its login itself is gone. */
export function isClaudeTerminalSignOut(normalized: string): boolean {
  return (
    SIGN_OUT_LOCAL.has(normalized) ||
    SIGN_OUT_API.has(normalized.replace(/^please run \/login \u00b7 /, ''))
  )
}

/** Claude reports a turn refused with a 403 as a sign-in block, but any other failed request as `error`.
 *  It is back at its prompt after both, so only a real sign-out waits for a person (#95799). */
export function claudeRefusalAsFailedTurn(report: ProgramStatusReport): ProgramStatusReport {
  if (report.app !== 'claude-code' || report.state !== 'blocked' || report.kind !== 'auth') {
    return report
  }
  const error = normalizeClaudeTerminalError(report.msg ?? '')
  if (!/\bapi error: 403\b/.test(error) || isClaudeTerminalSignOut(error)) {
    return report
  }
  const { kind: _signIn, ...failed } = report
  return { ...failed, state: 'error' }
}
