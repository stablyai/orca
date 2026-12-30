import type { ProgramStatusReport } from './protocol'

const SIGN_OUT_LOCAL = new Set([
  'not logged in · please run /login',
  'login expired · please run /login',
  'oauth token revoked · please run /login',
  'login reached its time limit · please run /login'
])

const SIGN_OUT_403_REASONS = [
  'oauth token has been revoked',
  'oauth access token has been revoked',
  'account is no longer a member of the organization',
  'account is no longer a member of the organization associated with this token',
  'this organization has been disabled'
]

const SIGN_OUT_API = new Set([
  'api error: 401 invalid authentication credentials',
  'api error: 401 oauth token has expired',
  ...SIGN_OUT_403_REASONS.map((reason) => `api error: 403 ${reason}`)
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

export const CLAUDE_ACCOUNT_ON_HOLD_ERROR = 'account_on_hold'
export const CLAUDE_ACCOUNT_ON_HOLD_MESSAGE =
  "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted"

const CLAUDE_ACCOUNT_ON_HOLD_TEXT =
  /^Your account is on hold and can't use Claude Code\. View details or appeal: https:\/\/claude\.ai\/restricted(?:\?ref=TS-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?(?: \(Reference: TS-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\))?$/

/** Exact untyped match for a real error carrying Claude's hold sentence and optional reference. */
export function isClaudeAccountOnHoldText(text: string | null | undefined): boolean {
  const trimmed = text?.trim()
  return Boolean(trimmed && trimmed.length <= 220 && CLAUDE_ACCOUNT_ON_HOLD_TEXT.test(trimmed))
}

/** Matches a row already marked noSubscription whose detail is a hold, even if reworded. */
export const isClaudeAccountOnHoldDetail = (text: unknown): boolean =>
  typeof text === 'string' && text.trimStart().startsWith('Your account is on hold')

/** Claude reports a turn refused with a 403 as a sign-in block, but any other failed request as `error`.
 *  It is back at its prompt after both, so only a real sign-out waits for a person (#95799). */
export function claudeRefusalAsFailedTurn(report: ProgramStatusReport): ProgramStatusReport {
  if (report.app !== 'claude-code' || report.state !== 'blocked' || report.kind !== 'auth') {
    return report
  }
  const error = normalizeClaudeTerminalError(report.msg ?? '')
  // Looser than the exact sign-out list: extra words around a sign-out must not release the hold.
  if (
    !/\bapi error: 403\b/.test(error) ||
    error.startsWith('please run /login') ||
    SIGN_OUT_403_REASONS.some((reason) => error.includes(reason))
  ) {
    return report
  }
  const { kind: _signIn, ...failed } = report
  return { ...failed, state: 'error' }
}
