// Marks the automation result notes a later /clear left out of the agent's context.
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { latestAgentSessionContextClearSequence } from '../agent-session/conversation-context/agent-session-context-clear'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { automationResultNoteOf } from './bot-automation-result-note'

/** What clearance needs to know about one note, kept after the note leaves the retained window. */
export type AutomationResultEvidence = {
  sequence: number
  read: boolean
}

/** Each automation result note in `items`, by row id; a read note stays read across observations. */
export function automationResultEvidenceOf(
  items: readonly Pick<AgentJournalRenderItem, 'body' | 'itemId' | 'sequence'>[]
): Map<string, AutomationResultEvidence> {
  const evidence = new Map<string, AutomationResultEvidence>()
  for (const { body, itemId, sequence } of items) {
    const note = body.kind === 'status' ? automationResultNoteOf(body) : null
    if (note) {
      evidence.set(itemId, { sequence, read: note.readWith !== undefined })
    }
  }
  return evidence
}

export function clearedAutomationResultIdsFromEvidence(
  evidence: ReadonlyMap<string, AutomationResultEvidence>,
  floor: number
): Set<string> {
  const cleared = new Set<string>()
  for (const [itemId, note] of evidence) {
    if (!note.read && note.sequence < floor) {
      cleared.add(itemId)
    }
  }
  return cleared
}

/** Row ids of unread notes a later /clear left out of the agent's context: they never ride. */
export function clearedAutomationResultIds(items: readonly AgentJournalRenderItem[]): Set<string> {
  return clearedAutomationResultIdsFromEvidence(
    automationResultEvidenceOf(items),
    latestAgentSessionContextClearSequence(items)
  )
}

/** Most notes a ledger retains; the oldest sequences evict first. A staged reply carries its own
 *  evidence, so eviction cannot release a quote the ledger would have revoked. */
export const AUTOMATION_RESULT_EVIDENCE_LIMIT = 64

export type AutomationResultClearanceLedger = {
  /** The journal this ledger was created for (session and epoch), so a new journal starts fresh. */
  readonly scope: string
  /** Notes currently retained, never past `AUTOMATION_RESULT_EVIDENCE_LIMIT`. */
  readonly size: number
  /** Folds notes and the latest committed /clear floor (from `items` or the host's `floorSequence`). */
  observe: (
    items: readonly Pick<AgentJournalRenderItem, 'body' | 'itemId' | 'sequence'>[],
    floorSequence?: number
  ) => void
  evidenceOf: (messageId: string) => AutomationResultEvidence | undefined
  /** The latest committed /clear sequence folded so far; 0 until one commits. */
  floorSequence: () => number
  /** Whether a later committed /clear left this unread note out, even after the note itself trimmed away. */
  isCleared: (messageId: string) => boolean
  clearedIds: () => Set<string>
}

/** Clearance evidence retained outside the journal window, so trimming the source note — or the
 *  divider — cannot make a committed /clear invisible. The floor only grows, and a note once read
 *  stays read; a refused /clear lands no divider and no floor, so its notes stay eligible. */
export function createAutomationResultClearanceLedger(scope = ''): AutomationResultClearanceLedger {
  const evidence = new Map<string, AutomationResultEvidence>()
  let floor = 0
  return {
    scope,
    get size() {
      return evidence.size
    },
    observe: (items, floorSequence = 0) => {
      floor = Math.max(floor, floorSequence, latestAgentSessionContextClearSequence(items))
      for (const [itemId, note] of automationResultEvidenceOf(items)) {
        const known = evidence.get(itemId)
        if (!known?.read) {
          evidence.set(itemId, note)
        }
      }
      while (evidence.size > AUTOMATION_RESULT_EVIDENCE_LIMIT) {
        let oldest: string | undefined
        let oldestSequence = Infinity
        for (const [itemId, note] of evidence) {
          if (note.sequence < oldestSequence) {
            oldest = itemId
            oldestSequence = note.sequence
          }
        }
        if (oldest === undefined) {
          break
        }
        evidence.delete(oldest)
      }
    },
    evidenceOf: (messageId) => evidence.get(messageId),
    floorSequence: () => floor,
    isCleared: (messageId) => {
      const note = evidence.get(messageId)
      return note !== undefined && !note.read && note.sequence < floor
    },
    clearedIds: () => clearedAutomationResultIdsFromEvidence(evidence, floor)
  }
}

export function withAutomationResultMarks(
  message: NativeChatMessage,
  cleared: ReadonlySet<string>
): NativeChatMessage {
  if (!cleared.has(message.id)) {
    return message
  }
  return {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === 'text' && block.automationResult
        ? { ...block, automationResultCleared: true as const }
        : block
    )
  }
}
