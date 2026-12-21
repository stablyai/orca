import { isRecord } from '../../../agent-status/child-work/agent-status-child-work-value-guards'
import { scanJsonObjectSummary, type ScannedJsonObject } from './mail-payload-json-prefix'

const INTERNAL_MAIL_PAYLOAD_KEYS = new Set([
  'botRequest',
  'botAnswer',
  'botItems',
  'sideChatHandover',
  '_orcaLifecycleRejection',
  'workerSettings',
  'dispatchId',
  'taskId',
  'stopReason',
  'failureKind',
  'turnOutcome',
  'stalledSince',
  'orcaContinues',
  'autoContinued',
  'autoContinueExhausted',
  'continueCancelled',
  'ownerSourced',
  'itemOwner',
  'askedInConversation'
])

/** Unambiguous prefixes of Orca-specific keys for payloads truncated inside a key name. */
const INTERNAL_MAIL_KEY_PREFIXES: readonly (readonly [key: string, minLength: number])[] = [
  ['botRequest', 5],
  ['botAnswer', 5],
  ['botItems', 5],
  ['sideChatHandover', 5],
  ['_orcaLifecycleRejection', 5],
  ['workerSettings', 7],
  ['dispatchId', 9],
  ['taskId', 5],
  ['stopReason', 5],
  ['failureKind', 8],
  ['turnOutcome', 5],
  ['stalledSince', 8],
  ['orcaContinues', 5],
  ['autoContinued', 5],
  ['autoContinueExhausted', 13],
  ['continueCancelled', 9],
  ['ownerSourced', 6],
  ['itemOwner', 5],
  ['askedInConversation', 6]
]

const APPROVAL_SPECIFIC_KEYS = new Set([
  'approvalId',
  'allowedActions',
  'allowForSession',
  'personOnly',
  'fromHelper'
])
const APPROVAL_KEY_PREFIXES: readonly (readonly [key: string, minLength: number])[] = [
  ['approvalId', 9],
  ['allowedActions', 8],
  ['allowForSession', 9],
  ['personOnly', 7],
  ['fromHelper', 7]
]
const APPROVAL_STATES = new Set(['open', 'answered', 'expired'])
const ORCHESTRATION_ENVELOPE_KEYS = new Set(['mailbox', 'dispatchId', 'taskId', 'runId'])

function matchesPrefix(
  candidate: string,
  prefixes: readonly (readonly [key: string, minLength: number])[]
): boolean {
  return prefixes.some(
    ([key, minLength]) => candidate.length >= minLength && key.startsWith(candidate)
  )
}

function isOrcaApprovalObject(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  if (
    typeof value.approvalId === 'string' &&
    (value.v === 1 || (typeof value.state === 'string' && APPROVAL_STATES.has(value.state)))
  ) {
    return true
  }
  if (value.v === 1 && isRecord(value.worker)) {
    return true
  }
  return (
    isRecord(value.worker) &&
    typeof value.worker.dispatchId === 'string' &&
    typeof value.worker.taskId === 'string'
  )
}

function isOrcaApprovalPrefix(approval: ScannedJsonObject): boolean {
  if (
    approval.keys.some((key) => APPROVAL_SPECIFIC_KEYS.has(key)) ||
    approval.numberValues.get('v') === 1
  ) {
    return true
  }
  const worker = approval.nestedObjects.get('worker')
  if (worker?.keys.some((key) => key === 'dispatchId' || key === 'taskId')) {
    return true
  }
  return Boolean(
    approval.incompleteKey && matchesPrefix(approval.incompleteKey, APPROVAL_KEY_PREFIXES)
  )
}

function isOrcaOrchestrationObject(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    value.message === 'mail-notice' ||
    value.message === 'task' ||
    Object.keys(value).some((key) => ORCHESTRATION_ENVELOPE_KEYS.has(key))
  )
}

function isOrcaOrchestrationPrefix(orch: ScannedJsonObject): boolean {
  const message = orch.stringValues.get('message')
  return (
    message === 'mail-notice' ||
    message === 'task' ||
    orch.keys.some((key) => ORCHESTRATION_ENVELOPE_KEYS.has(key))
  )
}

function isInternalCompleteObject(parsed: Record<string, unknown>): boolean {
  const keys = Object.keys(parsed)
  if (
    keys.some((key) => INTERNAL_MAIL_PAYLOAD_KEYS.has(key) || key.startsWith('workerSettings.'))
  ) {
    return true
  }
  if (isOrcaApprovalObject(parsed.approval) || isOrcaOrchestrationObject(parsed.orchestration)) {
    return true
  }
  const has = (key: string) => keys.includes(key)
  return (
    (has('reportId') && (has('outcome') || has('status'))) || (has('requestId') && has('sessionId'))
  )
}

function isInternalTruncatedObject(scanned: ScannedJsonObject): boolean {
  const { keys, incompleteKey } = scanned
  if (
    keys.some((key) => INTERNAL_MAIL_PAYLOAD_KEYS.has(key) || key.startsWith('workerSettings.'))
  ) {
    return true
  }
  const approval = scanned.nestedObjects.get('approval')
  if (approval && isOrcaApprovalPrefix(approval)) {
    return true
  }
  const orchestration = scanned.nestedObjects.get('orchestration')
  if (orchestration && isOrcaOrchestrationPrefix(orchestration)) {
    return true
  }
  const has = (key: string) => keys.includes(key)
  if (
    (has('reportId') && (has('outcome') || has('status'))) ||
    (has('requestId') && has('sessionId'))
  ) {
    return true
  }
  if (!incompleteKey) {
    return false
  }
  if (
    matchesPrefix(incompleteKey, INTERNAL_MAIL_KEY_PREFIXES) ||
    (incompleteKey.startsWith('workerSettings.') && incompleteKey.length > 'workerSettings.'.length)
  ) {
    return true
  }
  if (has('outcome') && incompleteKey.length >= 2 && 'reportId'.startsWith(incompleteKey)) {
    return true
  }
  if (has('status') && incompleteKey.length >= 5 && 'reportId'.startsWith(incompleteKey)) {
    return true
  }
  if (has('sessionId') && incompleteKey.length >= 4 && 'requestId'.startsWith(incompleteKey)) {
    return true
  }
  if (has('requestId') && incompleteKey.length >= 4 && 'sessionId'.startsWith(incompleteKey)) {
    return true
  }
  return false
}

/** Orca's internal control payloads are for the runtime and receiving agent, not for people. */
export function isInternalMailPayload(payload: string, options?: { truncated?: boolean }): boolean {
  const trimmed = payload.trim()
  if (!trimmed.startsWith('{')) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isRecord(parsed) && isInternalCompleteObject(parsed)
  } catch {
    return options?.truncated === true && isInternalTruncatedObject(scanJsonObjectSummary(trimmed))
  }
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(
  payload: string,
  options?: { truncated?: boolean }
): string | null {
  if (isInternalMailPayload(payload, options)) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
