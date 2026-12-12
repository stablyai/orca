/**
 * Who may use a saved login for an agent sign-in, and the record Orca keeps of each attempt.
 *
 * `agentAccess` lives on the entry inside the vault's sealed index. Only callers main verifies can be
 * listed: today that is a bot, proven by the Orca token handed to its run (ORCA_BOT_TOOLS_TOKEN),
 * keyed by the bot's id. Terminal handles and agent session ids are self-reported, so they always get
 * `ask`. No shape here carries a password, note or username.
 */
import type { BrowserPasswordAgentLoginStatus } from './browser-password-agent-login'

/** A caller a login may be used by without asking. A bot id is a random UUID that survives renames. */
export type BrowserPasswordAgentAllowedCaller = { kind: 'bot'; botId: string }

/**
 * - ask (or absent): a person confirms every agent use. The default.
 * - never: agents cannot use it; `logins` leaves it out and `login` answers `denied`.
 * - allow: the listed verified callers use it without a confirm; any other caller is asked.
 */
export type BrowserPasswordAgentAccess =
  | { mode: 'ask' }
  | { mode: 'never' }
  | { mode: 'allow'; callers: BrowserPasswordAgentAllowedCaller[] }

export const BROWSER_PASSWORD_AGENT_ACCESS_MAX_CALLERS = 32
const ID_MAX = 128

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAllowedCaller(value: unknown): value is BrowserPasswordAgentAllowedCaller {
  return (
    isRecord(value) &&
    value.kind === 'bot' &&
    typeof value.botId === 'string' &&
    value.botId.length > 0 &&
    value.botId.length <= ID_MAX
  )
}

/** The access an untrusted value names, or null when it is not one (IPC input, a vault's index). */
export function readBrowserPasswordAgentAccess(value: unknown): BrowserPasswordAgentAccess | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.mode === 'ask' || value.mode === 'never') {
    return { mode: value.mode }
  }
  if (
    value.mode !== 'allow' ||
    !Array.isArray(value.callers) ||
    value.callers.length > BROWSER_PASSWORD_AGENT_ACCESS_MAX_CALLERS
  ) {
    return null
  }
  // Array.from reads a hole (IPC's structured clone keeps them) as undefined, which fails the check;
  // `every` on the array itself would skip it.
  const callers: unknown[] = Array.from(value.callers)
  if (!callers.every(isAllowedCaller)) {
    return null
  }
  const ids = new Set(callers.map((caller) => caller.botId))
  return { mode: 'allow', callers: [...ids].map((botId) => ({ kind: 'bot', botId })) }
}

// ── Audit log ────────────────────────────────────────────────────────────────

/**
 * Who called, as main knows it. `verified` is true only for what main proved itself: a bot by its
 * token, a paired device by its pairing. `agent-session` ids and a plain `local-cli` are what the
 * caller's own environment says. A bot token that names no bot now (deleted, or Orca restarted) is
 * `{kind: 'bot', id: null, verified: false}`.
 */
export type BrowserPasswordAgentAuditCaller = {
  kind: 'bot' | 'paired-device' | 'agent-session' | 'local-cli' | 'desktop'
  id: string | null
  verified: boolean
}

/**
 * How the use was approved: by Touch ID or the confirm dialog, by the entry's allow rule, refused
 * (agent use is off, or the person declined), or `none` when nobody approved or refused it: the
 * call ended before any approval step (no matching login, page tainted, an error), or Orca could
 * not ask the person.
 */
export type BrowserPasswordAgentAuditApproval =
  | 'touch-id'
  | 'dialog'
  | 'allow-rule'
  | 'denied'
  | 'none'

/**
 * One line per agent `login` call, whatever its result, plus one before the password is filled.
 * Never a value or a username.
 */
export type BrowserPasswordAgentAuditRecord = {
  /** Epoch ms when the call ended, or, on a `started` line, when the fill began. */
  at: number
  entryId: string | null
  pageOrigin: string | null
  browserProfileId: string | null
  caller: BrowserPasswordAgentAuditCaller
  action: 'login'
  approval: BrowserPasswordAgentAuditApproval
  /** Set on both lines of an approved call: `started`, written before the fill, and its result. */
  useId?: string
  /**
   * The status the agent got, `error` when the call threw, or `started`: the password was about to
   * be filled and no result was recorded after (Orca quit, or that write failed).
   */
  result: BrowserPasswordAgentLoginStatus | 'error' | 'started'
}

/** Settings asks for the newest records first, optionally for one entry. */
export type BrowserPasswordAgentAuditQuery = { entryId?: string; limit?: number }
export const BROWSER_PASSWORD_AGENT_AUDIT_READ_MAX = 500

export type BrowserPasswordAgentAccessResult =
  | { ok: true }
  | { ok: false; reason: 'auth-failed' | 'not-found' | 'invalid' | 'unavailable' }
