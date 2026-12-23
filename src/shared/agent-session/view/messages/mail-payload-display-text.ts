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
function isOrcasOwn(payload: string): boolean {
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
    return isOrcasOwn(payload) ? null : payload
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
