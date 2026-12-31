import { matchesNativeChatFileReference } from '../../native-chat/input/composer/agent-image-paste'
import type {
  ChatAttachmentSpan,
  ChatAttachmentPart
} from '../../native-chat/attachments/native-chat-text-attachment-references'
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

export function agentSessionDraftText(body: AgentJournalMessageItem): string {
  const split = body.blocks.some((block) => block.type === 'text' && block.audioPath)
  return body.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join(split ? '' : '\n')
}

/** Text then images, retaining only picked skills still mentioned by $name. */
export function structuredAgentSessionSendBody(
  text: string,
  attachments: readonly StructuredAgentSessionAttachment[],
  skills: readonly AgentJournalSkillRef[] = [],
  audioRefs: readonly ChatAttachmentSpan[] = []
): z.infer<typeof SendBody> {
  const picked = pickedSkillsInText(text, skills)
  if (picked.length > MAX_SKILL_REFS) {
    throw new SkillRefLimitError()
  }
  const stored = structuredAgentSessionStoredText(text)
  const parts: ChatAttachmentPart[] = []
  let cursor = 0
  const seen = new Set<string>()
  for (const { start, end, path, token } of audioRefs) {
    if (
      start < cursor ||
      stored.slice(start, end) !== token ||
      !matchesNativeChatFileReference(token, path) ||
      seen.has(path)
    ) {
      continue
    }
    if (start > cursor) {
      parts.push({ text: stored.slice(cursor, start) })
    }
    parts.push({ text: token, path })
    seen.add(path)
    cursor = end
  }
  if (cursor < stored.length) {
    parts.push({ text: stored.slice(cursor) })
  }
  return {
    kind: 'message',
    role: 'user',
    blocks: [
      ...(stored
        ? parts.map((part) => ({
            type: 'text' as const,
            text: part.text,
            ...(part.path ? { audioPath: part.path } : {})
          }))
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

function textNamesSkill(text: string, name: string, sigil: '$' | '/'): boolean {
  const token = `${sigil}${name}`
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    // Match Codex mention boundaries: $review, ends at review.
    if (
      (sigil !== '/' || at === 0 || /\s/u.test(text.charAt(at - 1))) &&
      !/[\w:-]/u.test(text.charAt(at + token.length))
    ) {
      return true
    }
  }
  return false
}
