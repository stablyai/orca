import type { GlobalSettings } from '../../../settings/global-settings-types'
import { ownRetainedString } from '../../../text/own-retained-string'
import { shouldDetachTerminalTail, terminalModeScanTail } from '../escape/terminal-mode-scan-tail'

export type TerminalColorSchemeMode = 'dark' | 'light'

const MODE_2031_SCAN_TAIL_LIMIT = 128

// Contour/Kitty mode-2031 subscribers receive CSI ?997;1n for dark, ?997;2n for light.
export function mode2031SequenceFor(mode: TerminalColorSchemeMode): string {
  return mode === 'dark' ? '\x1b[?997;1n' : '\x1b[?997;2n'
}

export function resolveTerminalColorSchemeMode(
  settings: Pick<GlobalSettings, 'theme'> | null | undefined,
  systemPrefersDark: boolean
): TerminalColorSchemeMode {
  const theme = settings?.theme ?? 'system'
  return theme === 'system' ? (systemPrefersDark ? 'dark' : 'light') : theme
}

export type Mode2031ScanResult = {
  subscribe: boolean
  unsubscribe: boolean
  finalState: 'subscribed' | 'unsubscribed' | null
  tail: string
  /** An incomplete private-mode tail can still resolve to 2031; finalState remains provisional. */
  tailMayResolveToMode2031: boolean
}

export type Mode2031ReplyScanState = {
  tail: string
  pendingSubscribe: boolean
}

export type Mode2031ReplyDecision = 'subscribed' | 'unsubscribed' | null

export type Mode2031ReplyScanResult = {
  decision: Mode2031ReplyDecision
  state: Mode2031ReplyScanState
}

export const INITIAL_MODE_2031_REPLY_SCAN_STATE: Mode2031ReplyScanState = {
  tail: '',
  pendingSubscribe: false
}

const NO_MODE_2031_REPLY_DECISION: Mode2031ReplyScanResult = {
  decision: null,
  state: INITIAL_MODE_2031_REPLY_SCAN_STATE
}

const NO_MODE_2031_SEQUENCE: Mode2031ScanResult = {
  subscribe: false,
  unsubscribe: false,
  finalState: null,
  tail: '',
  tailMayResolveToMode2031: false
}

export function scanMode2031Sequences(previousTail: string, data: string): Mode2031ScanResult {
  if (!previousTail && !data.includes('\x1b') && !data.includes('\x9b')) {
    return NO_MODE_2031_SEQUENCE
  }
  const input = `${previousTail}${data}`
  const tail = extractPrivateModeScanTail(input)
  const result: Mode2031ScanResult = {
    subscribe: false,
    unsubscribe: false,
    finalState: null,
    tail,
    tailMayResolveToMode2031: tailCouldStillBeMode2031(tail)
  }
  // Colored output is full of escapes that cannot match; these literals are cheap to rule out.
  if (!input.includes('2031') && !input.includes('\x1bc') && !input.includes('!p')) {
    return result
  }
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
  const modeChangeRe = /\x1bc|(?:\x1b\[|\x9b)(?:!p|\?([0-9;]+)([hl]))/g
  let match: RegExpExecArray | null
  while ((match = modeChangeRe.exec(input)) !== null) {
    // Full (RIS) and soft (DECSTR) resets carry no params and clear every private mode.
    if (match[1] !== undefined && !hasMode2031(match[1])) {
      continue
    }
    if (match[2] === 'h') {
      result.subscribe = true
      result.finalState = 'subscribed'
    } else {
      result.unsubscribe = true
      result.finalState = 'unsubscribed'
    }
  }
  return result
}

export function scanMode2031ReplyDecision(
  previous: Mode2031ReplyScanState,
  data: string
): Mode2031ReplyScanResult {
  if (
    !previous.pendingSubscribe &&
    !previous.tail &&
    !data.includes('\x1b') &&
    !data.includes('\x9b')
  ) {
    return NO_MODE_2031_REPLY_DECISION
  }
  const scan = scanMode2031Sequences(previous.tail, data)
  let decision = scan.finalState
  let pendingSubscribe = previous.pendingSubscribe

  if (scan.finalState === 'unsubscribed') {
    pendingSubscribe = false
  } else if (scan.finalState === 'subscribed' || pendingSubscribe) {
    if (scan.tailMayResolveToMode2031) {
      decision = null
      pendingSubscribe = true
    } else {
      decision = 'subscribed'
      pendingSubscribe = false
    }
  }

  return {
    decision,
    state: { tail: scan.tail, pendingSubscribe }
  }
}

function hasMode2031(params: string): boolean {
  if (params.length <= 4) {
    return params === '2031'
  }
  return params.split(';').some((param) => Number(param) === 2031)
}

function extractPrivateModeScanTail(input: string): string {
  const tail = terminalModeScanTail(input, MODE_2031_SCAN_TAIL_LIMIT)
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
  if (!tail || /^(?:\x1b|(?:\x1b\[|\x9b)!?)$/.test(tail)) {
    return tail
  }
  const paramsStart = tail.startsWith('\x1b[?') ? 3 : tail.startsWith('\x9b?') ? 2 : 0
  if (!paramsStart || !isIncompletePrivateModeParams(tail.slice(paramsStart))) {
    return ''
  }
  // Match the replay tracker's budget, including its normalization of 8-bit CSI to ESC [.
  const retainedLength = tail.length + (paramsStart === 2 ? 1 : 0)
  return shouldDetachTerminalTail(input, tail, retainedLength) ? ownRetainedString(tail) : tail
}

function isIncompletePrivateModeParams(params: string): boolean {
  return /^[0-9;]*$/.test(params)
}

/** Hold provisional decisions while the next bytes could withdraw a 2031 subscription (#9993). */
function tailCouldStillBeMode2031(tail: string): boolean {
  // Any retained private-mode prefix can still append `;2031` before its final byte.
  return tail.length > 0
}
