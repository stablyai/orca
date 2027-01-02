import { escapeRegex } from '../../text/regex-escaping'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalSkillRef
} from '../journal/agent-session-journal-types'
import type { AgentSessionMutationEnvelope } from '../agent-session-wire'
import type { z } from 'zod'
import {
  MAX_SKILL_REFS,
  type SendBody
} from '../../rpc-contract/structured-agent-session/structured-agent-session-message-params'
import type { StructuredAgentId } from '../lifecycle/provider-handles/agent-session-provider-handle'
import { structuredAgentSessionPayloadFingerprint } from '../lifecycle/operations/structured-agent-session-mutation'

/** Control fields affect the operation fingerprint, never the body hash used for provider echoes. */
export type StructuredAgentSessionSendControl = {
  delivery?: 'queue-if-active'
  /** Written while a turn ran: if that turn fails first, it stays behind the cards already held. */
  writtenBehindTurn?: true
  options?: Readonly<Record<string, string>>
  selection?: Readonly<Record<string, string>>
  /** Harness the client's options/selection were composed for; mismatch drops stale options after a switch. */
  optionsAgent?: StructuredAgentId
  /** A cross-agent composer choice belongs to this send, not the chat's live selection. */
  targetSelection?: StructuredAgentSessionTargetSelection
  usageLimitContinuationOfTurnItemId?: string
  failedTurnContinuationOfTurnItemId?: string
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
}

export type StructuredAgentSessionTargetSelection = {
  agent: StructuredAgentId
  options?: Readonly<Record<string, string>>
  permissionMode?: string
}

export type StructuredAgentSessionSendMutation<
  Body extends AgentJournalMessageItem = AgentJournalMessageItem
> = StructuredAgentSessionSendControl & {
  envelope: AgentSessionMutationEnvelope
  body: Body
}

export function agentSessionSendControlFields(
  send: StructuredAgentSessionSendControl
): StructuredAgentSessionSendControl {
  return {
    ...(send.delivery ? { delivery: send.delivery } : {}),
    ...(send.writtenBehindTurn ? { writtenBehindTurn: true as const } : {}),
    ...(send.options ? { options: send.options } : {}),
    ...(send.selection !== undefined ? { selection: send.selection } : {}),
    ...(send.optionsAgent ? { optionsAgent: send.optionsAgent } : {}),
    ...(send.targetSelection ? { targetSelection: send.targetSelection } : {}),
    ...(send.usageLimitContinuationOfTurnItemId
      ? { usageLimitContinuationOfTurnItemId: send.usageLimitContinuationOfTurnItemId }
      : {}),
    ...(send.failedTurnContinuationOfTurnItemId
      ? { failedTurnContinuationOfTurnItemId: send.failedTurnContinuationOfTurnItemId }
      : {}),
    ...(send.usageLimitContinuation ? { usageLimitContinuation: send.usageLimitContinuation } : {})
  }
}

export function agentSessionSendFields(
  send: StructuredAgentSessionSendControl & { body: AgentJournalMessageItem }
): StructuredAgentSessionSendControl & { body: AgentJournalMessageItem } {
  return { body: agentSessionMessagePayload(send.body), ...agentSessionSendControlFields(send) }
}

/** Exclude sender metadata because the provider never receives it; preserve body hashes for legacy messages and echo matching. */
export function agentSessionMessagePayload(body: AgentJournalMessageItem): AgentJournalMessageItem {
  const {
    from: _sender,
    typedBy: _typedBy,
    quoted: _quoted,
    origin: _origin,
    asker: _asker,
    connectorConversation: _connectorConversation,
    leaveEligible: _leaveEligible,
    connectorDelivery: _connectorDelivery,
    connectorClaim: _connectorClaim,
    carriedCards: _carriedCards,
    carriedAskers: _carriedAskers,
    memorySource: _memorySource,
    triggeredBy: _triggeredBy,
    automationRun: _automationRun,
    itemOwner: _itemOwner,
    ...payload
  } = body
  return payload
}

/** The body-only hash a submission and a queued draft store, and a provider echo is matched by. */
export function agentSessionSendBodyFingerprint(
  sessionId: string,
  body: AgentJournalItemBody
): string {
  return structuredAgentSessionPayloadFingerprint({
    method: 'agentSession.send',
    sessionId,
    fields: { body: body.kind === 'message' ? agentSessionMessagePayload(body) : body }
  })
}

/** Host-owned sends use the same typed envelope/fingerprint as clients. */
export function structuredAgentSessionMessageSendMutation<Body extends AgentJournalMessageItem>(
  message: {
    sessionId: string
    clientOperationId: string
    /** Null where the host takes no fence: a shared agent's host, which may be away. */
    expectedRuntimeFence: number | null
    body: Body
  } & StructuredAgentSessionSendControl
): StructuredAgentSessionSendMutation<Body> {
  const control = agentSessionSendControlFields(message)
  return {
    envelope: {
      sessionId: message.sessionId,
      clientOperationId: message.clientOperationId,
      expectedRuntimeFence: message.expectedRuntimeFence,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId: message.sessionId,
        fields: agentSessionSendFields(message)
      })
    },
    body: message.body,
    ...control
  }
}

export type StructuredAgentSessionAttachment = {
  path: string
  previewUri: string
  /** The SSH connection a remote image lives on; kept by the client, never sent. */
  connectionId?: string
}

export class SkillRefLimitError extends Error {}

/** The words a send stores: its text without trailing whitespace. Reading the message back (Rewind,
 *  a queued edit) gives exactly this. */
export function structuredAgentSessionStoredText(text: string): string {
  return text.trimEnd()
}

/** Text then images, retaining only picked skills still mentioned in the draft. */
export function structuredAgentSessionSendBody(
  text: string,
  attachments: readonly StructuredAgentSessionAttachment[],
  skills: readonly AgentJournalSkillRef[] = []
): z.infer<typeof SendBody> {
  const picked = pickedSkillsInText(text, skills, ['$', '/'])
  if (picked.length > MAX_SKILL_REFS) {
    throw new SkillRefLimitError()
  }
  return {
    kind: 'message',
    role: 'user',
    blocks: [
      ...(text.trim().length > 0
        ? [{ type: 'text' as const, text: structuredAgentSessionStoredText(text) }]
        : []),
      ...attachments.map((attachment) => ({ type: 'image-ref' as const, path: attachment.path }))
    ],
    ...(picked.length > 0 ? { skills: picked } : {})
  }
}

export function pickedSkillsInText(
  text: string,
  skills: readonly AgentJournalSkillRef[],
  sigils: readonly ('$' | '/')[] = ['$']
): AgentJournalSkillRef[] {
  const seen = new Set<string>()
  return skills.filter((skill) => {
    if (seen.has(skill.path) || !sigils.some((sigil) => textNamesSkill(text, skill.name, sigil))) {
      return false
    }
    seen.add(skill.path)
    return true
  })
}

/** Preserve Codex's wire syntax for explicit picks, including hosts predating slash picks. */
export function codexPickedSkillText(
  text: string,
  skills: readonly AgentJournalSkillRef[]
): string {
  if (!text.includes('/') || skills.length === 0) {
    return text
  }
  const names = [...new Set(skills.map((skill) => skill.name))]
  const token = new RegExp(`(^|\\s)/(${names.map(escapeRegex).join('|')})(?![\\w:/-])`, 'gu')
  return text.replace(token, (_, prefix: string, name: string) => `${prefix}$${name}`)
}

export function hasLeadingSkill(text: string, skills: readonly AgentJournalSkillRef[]): boolean {
  const token = text.split(/\s/u, 1)[0]
  return skills.some((skill) => token === `/${skill.name}`)
}

function textNamesSkill(text: string, name: string, sigil: '$' | '/'): boolean {
  const token = `${sigil}${name}`
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    // Match Codex mention boundaries: $review, ends at review.
    if (
      (sigil !== '/' || at === 0 || /\s/u.test(text.charAt(at - 1))) &&
      !(sigil === '/' && text.charAt(at + token.length) === '/') &&
      !/[\w:-]/u.test(text.charAt(at + token.length))
    ) {
      return true
    }
  }
  return false
}
