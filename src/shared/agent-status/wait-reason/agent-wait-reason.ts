import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

/** Bounded so inline sidebar rows and IPC frames stay compact. */
export const AGENT_WAIT_REASON_MAX_LENGTH = 80

// Strip invisible bidi/zero-width formatting characters so labels cannot disguise text.
const INVISIBLE_FORMATTING_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
// Disallow C0/C1 control characters other than tab, LF, and CR (newlines are checked separately).
// oxlint-disable-next-line no-control-regex -- intentionally rejects control characters in user/agent input
const DISALLOWED_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/
// oxlint-disable-next-line no-control-regex -- intentionally strips all control characters from wire input
const ALL_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g
const LINE_BREAK_RE = /[\r\n\u2028\u2029]/
const HORIZONTAL_SPACE_RE = /[ \t]+/g
const ANY_WHITESPACE_RE = /[\s\u2028\u2029]+/g

export type AgentWaitReasonValidation = { ok: true; value: string } | { ok: false; error: string }

/** Strict validation for CLI/RPC writes: rejects control chars, embedded newlines, empty, and over-length values. */
export function validateAgentWaitReason(raw: string): AgentWaitReasonValidation {
  if (DISALLOWED_CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, error: 'Wait reason must not contain control characters.' }
  }
  const trimmed = raw.replace(INVISIBLE_FORMATTING_RE, '').trim()
  if (LINE_BREAK_RE.test(trimmed)) {
    return { ok: false, error: 'Wait reason must be a single line.' }
  }
  const collapsed = trimmed.replace(HORIZONTAL_SPACE_RE, ' ')
  if (!collapsed) {
    return { ok: false, error: 'Wait reason cannot be empty. Pass --clear to clear it.' }
  }
  if (collapsed.length > AGENT_WAIT_REASON_MAX_LENGTH) {
    return {
      ok: false,
      error: `Wait reason must be at most ${AGENT_WAIT_REASON_MAX_LENGTH} characters.`
    }
  }
  return { ok: true, value: collapsed }
}

/** Defensive wire/IPC normalizer: drops non-strings, strips control/invisible chars, collapses whitespace, and bounds length. */
export function normalizeAgentWaitReason(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const cleaned = value
    .replace(ALL_CONTROL_CHAR_RE, '')
    .replace(INVISIBLE_FORMATTING_RE, '')
    .replace(ANY_WHITESPACE_RE, ' ')
    .trim()
  if (!cleaned) {
    return undefined
  }
  return cleaned.length > AGENT_WAIT_REASON_MAX_LENGTH
    ? sliceAtCodeUnitLimit(cleaned, AGENT_WAIT_REASON_MAX_LENGTH).trimEnd()
    : cleaned
}
