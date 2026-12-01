import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { isBotReplyCommand } from './bot-reply-shell-command'
import {
  lookupMatchesTeardown,
  taskTeardownRole,
  type TeardownFamily
} from './turn-reply-task-teardown'
import { addressedBotWords, isQuietBotResult } from '../../bot-quiet-result'

/** A message that is only the quiet marker, however dressed: it says nothing to anyone. */
function quietOnly(said: string): boolean {
  return isQuietBotResult(said) && addressedBotWords(said) === null
}

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose. botProse: a bot's answer, all its root prose after the root agent's last tool call
 *  (text before a call was commentary; a child's calls and trailing background-task teardown run
 *  beside the answer) less quiet-only messages; the newest of those when nothing else was said, so
 *  the turn stays quiet. toolsRan: work inside the turn, a child's included, may have changed
 *  something (journalItemHasSideEffects); readers use it only for a turn with no answer, so once
 *  both answers are found it may stay false. */
export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): { prose: string; botProse: string; toolsRan: boolean; fromBeforeTeardown?: true } {
  let prose = ''
  const answer: string[] = []
  let quiet = ''
  let answered = false
  let teardownFamily: TeardownFamily | null = null
  let crossedTeardown = false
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
      // Any explicit bot reply in the turn (root or child) suppresses commentary recovered across teardown.
      if (
        crossedTeardown &&
        quiet &&
        item.body.kind === 'tool-call' &&
        isBotReplyCommand(item.body)
      ) {
        answer.length = 0
        answered = true
        teardownFamily = null
      } else if (isRootAgentJournalItem(item)) {
        const teardown =
          !answered && answer.length === 0 && item.body.kind === 'tool-call'
            ? taskTeardownRole(item.body)
            : null
        if (teardown?.role === 'kill') {
          teardownFamily = teardown.family
          crossedTeardown = true
        } else if (
          teardown?.role !== 'lookup' ||
          !lookupMatchesTeardown(teardown.family, teardownFamily)
        ) {
          answered = true
          teardownFamily = null
        }
      }
    } else if (!prose || !answered) {
      const said = rootAssistantProse(item)
      if (said.trim()) {
        prose ||= said
        if (!answered && quietOnly(said)) {
          quiet ||= said
        } else if (!answered) {
          teardownFamily = null
          // An earlier part's marker goes here; the last part's is the reader's, by its quiet rule.
          answer.push((answer.length === 0 ? said : (addressedBotWords(said) ?? said)).trim())
        }
      }
    }
    // Every answer is known: nothing earlier changes it, and an answered turn's toolsRan is unread.
    // When prose was recovered across trailing teardown + NO_REPLY, scan the rest of this turn's
    // rows for an earlier explicit `orca bot reply` call before stopping.
    const needsReplyAudit = crossedTeardown && answer.length > 0 && Boolean(quiet)
    if (answered && prose && !needsReplyAudit && (toolsRan || answer.length > 0 || quiet)) {
      break
    }
  }
  const botProse = answer.toReversed().join('\n\n') || quiet
  return {
    prose,
    botProse,
    toolsRan,
    ...(crossedTeardown && answer.length > 0 ? { fromBeforeTeardown: true as const } : {})
  }
}
