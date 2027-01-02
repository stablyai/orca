import {
  isTerminalQueryReply,
  terminalQueryReplyEnd
} from '../protocol/queries/terminal-query-reply'

// Why: xterm answers focus changes (CSI I / CSI O) through input that carries no provenance.
/* oxlint-disable no-control-regex -- terminal ESC reports are control sequences by definition */
const TERMINAL_FOCUS_REPORTS_ONLY_RE = /^\u001b\[[IO](?:\u001b\[[IO])*$/

// Why: xterm reports clicks, wheel and any-motion hover as input marked as the user's; none is text.
const TERMINAL_POINTER_REPORTS_ONLY_RE = /^(?:\u001b\[<\d+;\d+;\d+[Mm]|\u001b\[M[\s\S]{3})+$/
// Why: only button-less motion and wheel buttons, with any modifier; a click can paste or pick text in a TUI.
const TERMINAL_HOVER_OR_WHEEL_REPORTS_ONLY_RE =
  /^(?:\u001b\[<(?:35|39|43|47|51|55|59|6[3-9]|[78]\d|9[0-5]);\d+;\d+[Mm]|\u001b\[M[CGKOSW[_`-\u007f][\s\S]{2})+$/
const TERMINAL_REPORT_AT_OFFSET_RE = /\u001b\[(?:[IO]|<\d+;\d+;\d+[Mm]|M[\s\S]{3})/y
const KITTY_ENTER_AT_END_RE = /\u001b\[(?:13|57414)(?:;1(?::[12])?)?u$/
// Key releases, and presses of lock, print screen, pause, menu, media, volume and modifier keys.
const TEXTLESS_KEY_AT_OFFSET_RE =
  /\u001b\[(?:[\d;:]*:3[u~A-FHPQS]|57(?:35[89]|36[0-3]|4[345]\d)[\d;:]*u)/y
// 57400-57408 are the number pad's 1-9.
const QUESTION_ANSWER_RE = /^(?:[1-9yn ]|\u001b\[5740[0-8](?:;1(?::[12])?)?u)+$/i
// Keys that only move through an agent's question; the rest may be the start of a draft.
const QUESTION_MOVE_RE = /^(?:\u001b[[O](?:1;1:2)?[ABCD]|\t|\u001b\[Z)+$/
/* oxlint-enable no-control-regex */

/** The keys a person pressed in the payload, without reports, replies, key releases and keys that carry no text. */
export function typedTerminalKeys(payload: string): string {
  if (!payload.includes('\u001b')) {
    return payload
  }
  let keys = ''
  let offset = 0
  while (offset < payload.length) {
    if (payload.charCodeAt(offset) === 0x1b) {
      TERMINAL_REPORT_AT_OFFSET_RE.lastIndex = offset
      if (TERMINAL_REPORT_AT_OFFSET_RE.test(payload)) {
        offset = TERMINAL_REPORT_AT_OFFSET_RE.lastIndex
        continue
      }
      TEXTLESS_KEY_AT_OFFSET_RE.lastIndex = offset
      if (TEXTLESS_KEY_AT_OFFSET_RE.test(payload)) {
        offset = TEXTLESS_KEY_AT_OFFSET_RE.lastIndex
        continue
      }
      const queryEnd = terminalQueryReplyEnd(payload, offset)
      if (queryEnd > offset) {
        offset = queryEnd
        continue
      }
    }
    const next = payload.indexOf('\u001b', offset + 1)
    keys += payload.slice(offset, next === -1 ? payload.length : next)
    offset = next === -1 ? payload.length : next
  }
  return keys
}

export function endsWithTypedEnter(keys: string): boolean {
  if (keys.endsWith('\r')) {
    return !keys.endsWith('\u001b\r')
  }
  return keys.endsWith('u') && KITTY_ENTER_AT_END_RE.test(keys)
}

export function questionKeyKind(keys: string): 'answer' | 'move' | 'character' | null {
  if (endsWithTypedEnter(keys) || QUESTION_ANSWER_RE.test(keys)) {
    return 'answer'
  }
  if (QUESTION_MOVE_RE.test(keys)) {
    return 'move'
  }
  return /^[!-~]$/.test(keys) ? 'character' : null
}

export function isTerminalFocusReportOnly(payload: string): boolean {
  return TERMINAL_FOCUS_REPORTS_ONLY_RE.test(payload)
}

/** Only X10 or SGR mouse reports: pointer activity over the pane, not text sent to its program. */
export function isTerminalPointerReportOnly(payload: string): boolean {
  return TERMINAL_POINTER_REPORTS_ONLY_RE.test(payload)
}

/** Only mouse reports that cannot leave a draft behind: the pointer passing over the pane or scrolling it. */
export function isTerminalHoverOrWheelReportOnly(payload: string): boolean {
  return TERMINAL_HOVER_OR_WHEEL_REPORTS_ONLY_RE.test(payload)
}

/** Input with no provenance that no person typed: a whole terminal reply or only focus reports. */
export function isUntypedTerminalInput(payload: string): boolean {
  return isTerminalQueryReply(payload) || isTerminalFocusReportOnly(payload)
}

/** True when the payload contains anything beyond coalesced focus/pointer reports (and, unless already flag-classified, query replies). */
export function isPersonTypedTerminalInput(
  payload: string,
  options?: { excludeQueryReplies?: boolean }
): boolean {
  const excludeQueryReplies = options?.excludeQueryReplies !== false
  let offset = 0
  while (offset < payload.length) {
    if (payload.charCodeAt(offset) !== 0x1b) {
      return true
    }
    TERMINAL_REPORT_AT_OFFSET_RE.lastIndex = offset
    if (TERMINAL_REPORT_AT_OFFSET_RE.test(payload)) {
      offset = TERMINAL_REPORT_AT_OFFSET_RE.lastIndex
      continue
    }
    if (excludeQueryReplies) {
      const queryEnd = terminalQueryReplyEnd(payload, offset)
      if (queryEnd > offset) {
        offset = queryEnd
        continue
      }
    }
    return true
  }
  return false
}
