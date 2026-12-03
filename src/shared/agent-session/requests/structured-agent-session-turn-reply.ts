import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { extendTaskTeardown, type TaskTeardownSuffix } from './turn-reply-task-teardown'
import { addressedBotWords, isQuietBotResult } from '../../bot-quiet-result'

/** A message that is only the quiet marker, however dressed: it says nothing to anyone. */
function quietOnly(said: string): boolean {
  return isQuietBotResult(said) && addressedBotWords(said) === null
}

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose. botProse: a bot's answer, all its root prose after the root agent's last non-teardown
 *  tool call (text before a call was commentary; a child's calls run beside the answer; completed
 *  trailing background-task teardown calls are transparent) less quiet-only messages; the newest of
 *  those when nothing else was said, so the turn stays quiet.
 *  toolsRan: work inside the turn, a child's included, may have changed something
 *  (journalItemHasSideEffects); readers use it only for a turn with no answer, so once both answers
 *  are found it may stay false. */
export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): { prose: string; botProse: string; toolsRan: boolean } {
  let prose = ''
  const answer: string[] = []
  let quiet = ''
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
    toolsRan ||= journalItemHasSideEffects(item.body)
    // A file edit recorded as a diff ends the commentary before it, like any tool call.
    if (item.body.kind === 'diff') {
      answered ||= isRootAgentJournalItem(item)
    } else if (item.body.kind === 'tool-call') {
      if (!answered && isRootAgentJournalItem(item)) {
        const next = answer.length === 0 ? extendTaskTeardown(teardown, item.body) : undefined
        if (next) {
          teardown = next
        } else {
          answered = true
        }
      }
    } else if (!prose || !answered) {
      const said = rootAssistantProse(item)
      if (said.trim()) {
        prose ||= said
        if (!answered && quietOnly(said)) {
          quiet ||= said
        } else if (!answered) {
          if (teardown?.kind === 'lookup') {
            answered = true
          } else {
            // An earlier part's marker goes here; the last part's is the reader's, by its quiet rule.
            answer.push((answer.length === 0 ? said : (addressedBotWords(said) ?? said)).trim())
          }
        }
      }
    }
    // Every answer is known: nothing earlier changes it, and an answered turn's toolsRan is unread.
    if (answered && prose && (toolsRan || answer.length > 0 || quiet)) {
      break
    }
  }
  return { prose, botProse: answer.toReversed().join('\n\n') || quiet, toolsRan }
}
