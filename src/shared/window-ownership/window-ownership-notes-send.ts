import type { AgentDotState } from '../agent-dot-state'
import type { AgentType } from '../agent-status/contracts/agent-status-types'
import { AGENT_LIST_STATUS_RANK } from '../agent-status/presentation/agent-list-status'
import type { ExecutionHostId } from '../execution-host/execution-host'
import { isPlainRecord } from '../validation/plain-record'
import { isNonEmptyString, parseExactHostId } from './window-claim-codec'
import type { WindowWorkspaceRef } from './window-claims'

export const OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL = 'ownership:listNotesSendTargets'
export const OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL = 'ownership:notesSendTargetsRequest'
export const OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL = 'ownership:notesSendTargetsReply'
export const OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL = 'ownership:sendNotesToAgent'
export const OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL = 'ownership:sendNotesToAgentRequest'
export const OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL = 'ownership:sendNotesToAgentReply'
export const OWNERSHIP_SEND_NOTES_TO_AGENT_SETTLED_CHANNEL = 'ownership:sendNotesToAgentSettled'

export type CrossWindowNotesMessageTarget =
  | { readonly kind: 'terminal'; readonly tabId: string; readonly leafId: string }
  | { readonly kind: 'structured-session'; readonly sessionId: string }

export type CrossWindowNotesSendTarget = {
  readonly windowKey: string
  readonly paneKey: string
  readonly tabId: string
  readonly messageTarget: CrossWindowNotesMessageTarget
  readonly agentType: AgentType | null | undefined
  readonly tabTitle: string
  readonly name: string
  readonly dotState: AgentDotState
  readonly timestampMs: number | null
  readonly status: 'eligible' | 'disabled'
  readonly disabledReason?: string
  /** The workspace a moved agent still works in; null when its window cannot name it. */
  readonly worksIn?: string | null
}

export type WindowLocalNotesSendTarget = Omit<CrossWindowNotesSendTarget, 'windowKey'>

export type OwnershipNotesSendTargetsQuery = {
  readonly requestId: string
  readonly workspace: WindowWorkspaceRef
}

export type OwnershipNotesSendTargetsReply = {
  readonly requestId: string
  readonly targets: readonly WindowLocalNotesSendTarget[]
}

export type OwnershipSendNotesToAgentInput = {
  readonly windowKey: string
  readonly workspace: WindowWorkspaceRef
  readonly paneKey: string
  readonly target: CrossWindowNotesMessageTarget
  readonly prompt: string
  /** The notes' screenshots, and the host they are on. */
  readonly imagePaths?: readonly string[]
  readonly sourceHostId?: ExecutionHostId
  readonly mode?: 'send' | 'add-to-chat'
}

export type OwnershipSendNotesToAgentRequest = OwnershipSendNotesToAgentInput & {
  readonly requestId: string
}

export type OwnershipSendNotesToAgentStatus =
  | 'sent'
  | 'sent-without-all-images'
  | 'empty'
  | 'no-active-terminal'
  | 'no-agent'
  | 'permission'
  | 'approval-unseen'
  | 'host-update-required'
  | 'status-unavailable'
  | 'not-ready'
  | 'not-writable'
  | 'partial-submit-failed'
  | 'unconfirmed'

export type OwnershipSendNotesToAgentResult = {
  readonly status: OwnershipSendNotesToAgentStatus
  readonly code?: string
  readonly disabledReason?: string
  /** Set when the router timed out before the receiver finished, so a late reply can reconcile delivery. */
  readonly deliveryId?: string
}

export type OwnershipSendNotesToAgentReply = {
  readonly requestId: string
  readonly result: OwnershipSendNotesToAgentResult
}

export type OwnershipSendNotesSettledNotice = {
  readonly deliveryId: string
  readonly result: OwnershipSendNotesToAgentResult
}

const VALID_SEND_STATUSES = new Set<string>([
  'sent',
  'sent-without-all-images',
  'empty',
  'no-active-terminal',
  'no-agent',
  'permission',
  'approval-unseen',
  'host-update-required',
  'status-unavailable',
  'not-ready',
  'not-writable',
  'partial-submit-failed',
  'unconfirmed'
])

export function parseNotesWorkspaceRef(raw: unknown): WindowWorkspaceRef | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (!hostId || !isNonEmptyString(raw.workspaceKey)) {
    return null
  }
  return { hostId, workspaceKey: raw.workspaceKey }
}

function parseCrossWindowNotesMessageTarget(raw: unknown): CrossWindowNotesMessageTarget | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  if (raw.kind === 'terminal') {
    if (!isNonEmptyString(raw.tabId) || !isNonEmptyString(raw.leafId)) {
      return null
    }
    return { kind: 'terminal', tabId: raw.tabId, leafId: raw.leafId }
  }
  if (raw.kind === 'structured-session') {
    if (!isNonEmptyString(raw.sessionId)) {
      return null
    }
    return { kind: 'structured-session', sessionId: raw.sessionId }
  }
  return null
}

function parseWindowLocalNotesSendTarget(raw: unknown): WindowLocalNotesSendTarget | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const messageTarget = parseCrossWindowNotesMessageTarget(raw.messageTarget)
  if (
    !messageTarget ||
    !isNonEmptyString(raw.paneKey) ||
    !isNonEmptyString(raw.tabId) ||
    typeof raw.tabTitle !== 'string' ||
    typeof raw.name !== 'string' ||
    typeof raw.dotState !== 'string' ||
    !Object.hasOwn(AGENT_LIST_STATUS_RANK, raw.dotState) ||
    (raw.status !== 'eligible' && raw.status !== 'disabled') ||
    (raw.timestampMs !== null &&
      (typeof raw.timestampMs !== 'number' || !Number.isFinite(raw.timestampMs))) ||
    (raw.agentType !== null && raw.agentType !== undefined && typeof raw.agentType !== 'string') ||
    (raw.disabledReason !== undefined && typeof raw.disabledReason !== 'string') ||
    (raw.worksIn !== undefined && raw.worksIn !== null && typeof raw.worksIn !== 'string')
  ) {
    return null
  }
  return {
    paneKey: raw.paneKey,
    tabId: raw.tabId,
    messageTarget,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated string/nullish AgentType from sibling full-trust renderer.
    agentType: raw.agentType as AgentType | null | undefined,
    tabTitle: raw.tabTitle,
    name: raw.name,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against exhaustive AGENT_LIST_STATUS_RANK keys.
    dotState: raw.dotState as AgentDotState,
    timestampMs: raw.timestampMs,
    status: raw.status,
    ...(raw.disabledReason ? { disabledReason: raw.disabledReason } : {}),
    ...(raw.worksIn !== undefined ? { worksIn: raw.worksIn } : {})
  }
}

export function parseOwnershipNotesSendTargetsReply(
  raw: unknown
): OwnershipNotesSendTargetsReply | null {
  if (!isPlainRecord(raw) || !isNonEmptyString(raw.requestId) || !Array.isArray(raw.targets)) {
    return null
  }
  const targets: WindowLocalNotesSendTarget[] = []
  for (const item of raw.targets) {
    const parsed = parseWindowLocalNotesSendTarget(item)
    if (parsed) {
      targets.push(parsed)
    }
  }
  return { requestId: raw.requestId, targets }
}

export function parseOwnershipSendNotesToAgentInput(
  raw: unknown
): OwnershipSendNotesToAgentInput | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const workspace = parseNotesWorkspaceRef(raw.workspace)
  const target = parseCrossWindowNotesMessageTarget(raw.target)
  const sourceHostId =
    raw.sourceHostId === undefined ? undefined : parseExactHostId(raw.sourceHostId)
  const imagePaths = raw.imagePaths
  if (
    !workspace ||
    !target ||
    sourceHostId === null ||
    (imagePaths !== undefined &&
      !(Array.isArray(imagePaths) && imagePaths.every(isNonEmptyString))) ||
    !isNonEmptyString(raw.windowKey) ||
    !isNonEmptyString(raw.paneKey) ||
    typeof raw.prompt !== 'string' ||
    (raw.mode !== undefined && raw.mode !== 'send' && raw.mode !== 'add-to-chat')
  ) {
    return null
  }
  return {
    windowKey: raw.windowKey,
    workspace,
    paneKey: raw.paneKey,
    target,
    prompt: raw.prompt,
    ...(imagePaths ? { imagePaths } : {}),
    ...(sourceHostId ? { sourceHostId } : {}),
    ...(raw.mode ? { mode: raw.mode } : {})
  }
}

export function parseOwnershipSendNotesToAgentReply(
  raw: unknown
): OwnershipSendNotesToAgentReply | null {
  if (!isPlainRecord(raw) || !isNonEmptyString(raw.requestId) || !isPlainRecord(raw.result)) {
    return null
  }
  const status = raw.result.status
  if (
    typeof status !== 'string' ||
    !VALID_SEND_STATUSES.has(status) ||
    (raw.result.code !== undefined && typeof raw.result.code !== 'string') ||
    (raw.result.disabledReason !== undefined && typeof raw.result.disabledReason !== 'string')
  ) {
    return null
  }
  return {
    requestId: raw.requestId,
    result: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against VALID_SEND_STATUSES.
      status: status as OwnershipSendNotesToAgentStatus,
      ...(raw.result.code ? { code: raw.result.code } : {}),
      ...(raw.result.disabledReason ? { disabledReason: raw.result.disabledReason } : {})
    }
  }
}
