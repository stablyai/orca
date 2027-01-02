import { isRuntimePathAbsolute } from '../../../file-access/cross-platform-path'
import { isPlainRecord } from '../../../validation/plain-record'

export const WORKER_REPORT_PATH_FENCE = 'report-path'

/** What Orca writes for itself: the fields that show it, then what may stand beside them. A notice is
 *  here only where its text tells people all of it but Orca's ids. */
const ORCAS_OWN: readonly (readonly [readonly string[], readonly string[]])[] = [
  [['aboutRequest'], []],
  [['botAnswer', 'requestId'], ['aboutRequest']],
  [['botRequestNotice'], ['aboutRequest']],
  [['botItems'], ['itemOwner', 'ownerSourced', 'images', 'askedInConversation', 'isFor']],
  [['botWish'], ['askedInConversation', 'isFor']],
  [['workerSettings'], []],
  [
    ['sideChatHandover', 'botId', 'reason'],
    [
      'runIds',
      'dispatchIds',
      'itemNumbers',
      'automationIds',
      'questionMessageIds',
      'incomingRequestIds'
    ]
  ],
  [
    ['automationId', 'runId', 'notice', 'promptId'],
    ['chatSessionId', 'what']
  ],
  [['automationId', 'runId', 'notice', 'turnItemId', 'waitedMs'], ['chatSessionId']],
  [
    ['automationId', 'runId', 'notice', 'blockedReason'],
    ['terminalPaneKey', 'what']
  ]
]

/** Whether a complete payload holds nothing but such fields; one with anything else is shown whole. */
export function isOrcasOwnPayload(payload: string): boolean {
  try {
    const parsed: unknown = JSON.parse(payload)
    return (
      isPlainRecord(parsed) &&
      ORCAS_OWN.some(
        ([own, beside]) =>
          own.every((field) => field in parsed) &&
          Object.keys(parsed).every((field) => own.includes(field) || beside.includes(field))
      )
    )
  } catch {
    return false
  }
}

/** Orca's instructions to the receiving agent are not for people; the sender's own payload beside them is. */
function payloadForPeople(payload: string): string | null {
  if (!payload.startsWith('{"botRequest":')) {
    return isOrcasOwnPayload(payload) ? null : payload
  }
  try {
    const request: { senderPayload?: unknown } = JSON.parse(payload)
    const { senderPayload } = request
    if (senderPayload === undefined) {
      return null
    }
    return typeof senderPayload === 'string' ? senderPayload : JSON.stringify(senderPayload)
  } catch {
    // Cut short on a shortened chat row.
    return null
  }
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(rawPayload: string, workerReport = false): string | null {
  const payload = payloadForPeople(rawPayload)
  if (payload === null) {
    return null
  }
  if (workerReport) {
    const report = workerReportPayload(payload)
    if (report) {
      const [path, details] = report
      return `${fencedText(path, WORKER_REPORT_PATH_FENCE)}\n\n${fencedText(details)}`
    }
  }
  return fencedText(payload)
}

function workerReportPayload(payload: string): [path: string, details: string] | null {
  try {
    const report: unknown = JSON.parse(payload)
    if (
      report &&
      typeof report === 'object' &&
      !Array.isArray(report) &&
      'outcome' in report &&
      report.outcome === 'succeeded' &&
      'reportPath' in report &&
      typeof report.reportPath === 'string' &&
      report.reportPath.length <= 4096 &&
      isRuntimePathAbsolute(report.reportPath) &&
      !/\p{Cc}/u.test(report.reportPath) &&
      JSON.stringify(report) === payload
    ) {
      const { reportPath, ...details } = report
      return [reportPath, JSON.stringify(details)]
    }
  } catch {
    return null
  }
  return null
}

function fencedText(payload: string, language = ''): string {
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}${language}\n${payload}\n${fence}`
}

const UNORDERED_LIST_MARKER = /^[-+*](?=[ \t]|$)/
const ORDERED_LIST_MARKER = /^\d{1,9}[.)](?=[ \t]|$)/
const THEMATIC_BREAK = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const ATX_HEADING = /^#{1,6}(?=[ \t]|$)/

function leadingIndent(line: string): { indent: number; offset: number } {
  let indent = 0
  let offset = 0
  while (offset < line.length) {
    const ch = line.charCodeAt(offset)
    if (ch === 32) {
      indent += 1
      offset += 1
    } else if (ch === 9) {
      indent += 4 - (indent % 4)
      offset += 1
    } else {
      break
    }
  }
  return { indent, offset }
}

function listContentIndent(line: string, indent: number, offset: number): number | null {
  if (indent > 3) {
    return null
  }
  const rest = line.slice(offset)
  if (THEMATIC_BREAK.test(rest)) {
    return null
  }
  const marker = UNORDERED_LIST_MARKER.exec(rest)?.[0] ?? ORDERED_LIST_MARKER.exec(rest)?.[0]
  if (!marker) {
    return null
  }
  let col = indent + marker.length
  let index = offset + marker.length
  let spaces = 0
  while (index < line.length) {
    const ch = line.charCodeAt(index)
    if (ch === 32) {
      col += 1
      spaces += 1
      index += 1
    } else if (ch === 9) {
      const step = 4 - (col % 4)
      col += step
      spaces += step
      index += 1
    } else {
      break
    }
  }
  if (index === line.length || spaces >= 5) {
    return indent + marker.length + 1
  }
  return col
}

function openingFence(
  line: string,
  indent: number,
  offset: number
): { char: string; length: number } | null {
  if (indent > 3 || offset >= line.length) {
    return null
  }
  const char = line[offset]
  if (char !== '`' && char !== '~') {
    return null
  }
  let end = offset
  while (end < line.length && line[end] === char) {
    end += 1
  }
  const length = end - offset
  if (length < 3) {
    return null
  }
  if (char === '`' && line.includes('`', end)) {
    return null
  }
  return { char, length }
}

function isClosingFence(
  line: string,
  indent: number,
  offset: number,
  open: { char: string; length: number }
): boolean {
  if (indent > 3) {
    return false
  }
  let end = offset
  while (end < line.length && line[end] === open.char) {
    end += 1
  }
  if (end - offset < open.length) {
    return false
  }
  for (let i = end; i < line.length; i += 1) {
    if (line[i] !== ' ' && line[i] !== '\t') {
      return false
    }
  }
  return true
}

function interruptsParagraph(line: string, indent: number, offset: number): boolean {
  if (indent > 3) {
    return false
  }
  const rest = line.slice(offset)
  return (
    rest.startsWith('>') ||
    THEMATIC_BREAK.test(rest) ||
    ATX_HEADING.test(rest) ||
    openingFence(line, indent, offset) !== null ||
    listContentIndent(line, indent, offset) !== null
  )
}

function unclosedTopLevelFence(markdown: string): string | null {
  let open: { char: string; length: number } | null = null
  let listIndent: number | null = null
  let afterBlank = false

  for (const line of markdown.split(/\r\n|\n|\r/)) {
    const { indent, offset } = leadingIndent(line)
    if (open) {
      if (isClosingFence(line, indent, offset, open)) {
        open = null
      }
      continue
    }
    if (offset === line.length) {
      afterBlank = true
      continue
    }
    if (listIndent !== null) {
      if (indent >= listIndent) {
        afterBlank = false
        continue
      }
      if (!afterBlank && !interruptsParagraph(line, indent, offset)) {
        continue
      }
      listIndent = null
    }
    afterBlank = false
    const nextListIndent = listContentIndent(line, indent, offset)
    if (nextListIndent !== null) {
      listIndent = nextListIndent
      continue
    }
    open = openingFence(line, indent, offset)
  }

  return open ? open.char.repeat(open.length) : null
}

/** Closes any unclosed top-level Markdown code fence in `preceding` so `payload` renders as its own block. */
export function joinMailBodyAndPayload(preceding: string, payload: string): string {
  if (!preceding) {
    return payload
  }
  const fence = unclosedTopLevelFence(preceding)
  if (!fence) {
    return `${preceding}\n\n${payload}`
  }
  const breakBeforeFence = preceding.endsWith('\n') || preceding.endsWith('\r') ? '' : '\n'
  return `${preceding}${breakBeforeFence}${fence}\n\n${payload}`
}
