import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { taskTeardownStep } from './turn-reply-task-teardown'
import { addressedBotWords, isQuietBotResult } from '../../bot-quiet-result'

/** A message that is only the quiet marker, however dressed: it says nothing to anyone. */
function quietOnly(said: string): boolean {
  return isQuietBotResult(said) && addressedBotWords(said) === null
}

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose. botProse: a bot's answer, all its root prose after the root agent's last tool call
 *  (text before a call was commentary; a child's calls run beside the answer) less quiet-only
 *  messages; the newest of those when nothing else was said, so the turn stays quiet.
 *  beforeTeardownProse: words that a connector can send if the turn has not already replied.
 *  toolsRan: work inside the turn, a child's included, may have changed something
 *  (journalItemHasSideEffects); readers use it only for a turn with no answer, so once both answers
 *  are found it may stay false. */
export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): { prose: string; botProse: string; toolsRan: boolean; beforeTeardownProse?: string } {
  let prose = ''
  const answer: string[] = []
  let quiet = ''
  let answered = false
  let teardown: 'task' | 'subagent' | 'stop' | undefined
  // A status after a kill needs a matching task ID before the scan can cross it.
  let pendingStatus: string | undefined
  let seen = false
  let toolsRan = false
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
    if (item.body.kind === 'tool-call' || item.body.kind === 'diff') {
      if (!answered && isRootAgentJournalItem(item)) {
        const step =
          quiet && answer.length === 0 && item.body.kind === 'tool-call'
            ? taskTeardownStep(item.body)
            : undefined
        if (step?.kind === 'kill' && (!pendingStatus || pendingStatus === step.taskId)) {
          teardown = 'task'
          pendingStatus = undefined
        } else if (step?.kind === 'status' && (!pendingStatus || pendingStatus === step.taskId)) {
          if (teardown !== 'task') {
            pendingStatus = step.taskId
          }
        } else if (!pendingStatus && step?.kind === 'subagent-kill') {
          teardown = 'subagent'
        } else if (!pendingStatus && step?.kind === 'stop') {
          teardown = 'stop'
        } else if (
          pendingStatus ||
          !(
            (step?.kind === 'task-list' && teardown === 'task') ||
            (step?.kind === 'subagent-list' && teardown === 'subagent') ||
            (step?.kind === 'stop-search' && teardown === 'stop')
          )
        ) {
          answered = true
        }
      }
    } else if (!prose || !answered) {
      const said = rootAssistantProse(item)
      if (said.trim()) {
        prose ||= said
        if (!answered && quietOnly(said)) {
          quiet ||= said
        } else if (!answered && !pendingStatus) {
          // An earlier part's marker goes here; the last part's is the reader's, by its quiet rule.
          answer.push((answer.length === 0 ? said : (addressedBotWords(said) ?? said)).trim())
        } else if (pendingStatus) {
          answered = true
        }
      }
    }
    // Every answer is known: nothing earlier changes it, and an answered turn's toolsRan is unread.
    if (answered && prose && (toolsRan || answer.length > 0 || quiet)) {
      break
    }
  }
  const words = answer.toReversed().join('\n\n')
  return teardown && words
    ? { prose, botProse: quiet, toolsRan, beforeTeardownProse: words }
    : { prose, botProse: words || quiet, toolsRan }
}
