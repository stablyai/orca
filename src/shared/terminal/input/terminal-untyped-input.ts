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
/* oxlint-enable no-control-regex */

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
