import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { isAgentSessionReplyBoundaryFrame } from '../journal/agent-session-reply-boundary'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { extendTaskTeardown, type TaskTeardownSuffix } from './turn-reply-task-teardown'
import { isQuietBotResult, stripQuietBotMarker } from '../../bot-quiet-result'

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose (or the recovered step's newest raw prose when a post-boundary wakeup ended quietly).
 *  botProse: a bot's answer, all its root prose after the root agent's last non-teardown
 *  tool call (text before a call was commentary; a child's calls run beside the answer; completed
 *  trailing background-task teardown calls are transparent) less quiet-only messages; the newest of
 *  those when nothing else was said, so the turn stays quiet.
 *  toolsRan: work inside the turn, a child's included, may have changed something
 *  (journalItemHasSideEffects); readers use it only for a turn with no answer, so once both answers
 *  are found it may stay false. */
function scanStructuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): {
  prose: string
  botProse: string
  botProseParts: readonly { text: string; itemId: string }[]
  toolsRan: boolean
} {
  let prose = ''
  let stepProse = ''
  const answer: { text: string; itemId: string }[] = []
  let quiet: { text: string; itemId: string } | undefined
  let answered = false
  let seen = false
  let toolsRan = false
  let teardown: TaskTeardownSuffix | undefined
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item?.turnScope?.kind !== 'turn') {
      continue
    }
    if (item.turnScope.turnItemId !== turnItemId) {
      // The root agent runs one turn at a time: its row of another, past this turn's, is older.
      if (seen && isRootAgentJournalItem(item)) {
        break
      }
      continue
    }
    seen = true
    const { body } = item
    if (!toolsRan) {
      toolsRan = journalItemHasSideEffects(body)
    }
    if (body.kind === 'status') {
      // A silent wakeup after a reply boundary cannot swallow the earlier reply.
      if (
        answer.length === 0 &&
        isRootAgentJournalItem(item) &&
        isAgentSessionReplyBoundaryFrame(body.providerFrame)
      ) {
        answered = false
        teardown = undefined
        stepProse = ''
      }
      continue
    }
    if (answered) {
      if (!prose) {
        const said = rootAssistantProse(item)
        if (said.trim()) {
          prose = said
        }
      }
    } else if (body.kind === 'diff') {
      // A file edit recorded as a diff ends the commentary before it, like any tool call.
      answered = isRootAgentJournalItem(item)
    } else if (body.kind === 'tool-call') {
      if (isRootAgentJournalItem(item)) {
        const next = answer.length === 0 ? extendTaskTeardown(teardown, body) : undefined
        if (next) {
          teardown = next
        } else {
          answered = true
        }
      }
    } else {
      const said = rootAssistantProse(item)
      if (said.trim()) {
        prose ||= said
        stepProse ||= said
        if (isQuietBotResult(said)) {
          quiet ??= { text: said, itemId: item.itemId }
        } else if (teardown?.kind === 'lookup') {
          answered = true
        } else {
          answer.push({ text: stripQuietBotMarker(said).trim(), itemId: item.itemId })
        }
      }
    }
    // Every answer is known once a real reply or non-quiet side effect is bounded; a quiet wakeup may sit past a reply boundary.
    if (answered && prose && (answer.length > 0 || (toolsRan && !quiet))) {
      break
    }
  }
  const botProseParts = answer.length > 0 ? answer.toReversed() : quiet ? [quiet] : []
  return {
    prose: answer.length > 0 ? stepProse : prose,
    botProse: botProseParts.map(({ text }) => text).join('\n\n'),
    botProseParts,
    toolsRan
  }
}

export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): { prose: string; botProse: string; toolsRan: boolean } {
  const { prose, botProse, toolsRan } = scanStructuredAgentSessionTurnReply(items, turnItemId)
  return { prose, botProse, toolsRan }
}

/** Same scan as `structuredAgentSessionTurnReply`, also exposing the ordered assistant item parts
 *  that compose `botProse` so callers can anchor a sliced reply to its starting message item. */
export const structuredAgentSessionTurnReplyWithParts = scanStructuredAgentSessionTurnReply
