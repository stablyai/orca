import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { isAgentSessionReplyBoundaryFrame } from '../journal/agent-session-reply-boundary'
import { parseAskFromToolInput } from '../../native-chat/input/native-chat-ask'
import { isStructuredAgentSessionCommandEntry } from './structured-agent-session-command-entry'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { extendTaskTeardown, type TaskTeardownSuffix } from './turn-reply-task-teardown'
import { isQuietBotResult, stripQuietBotMarker } from '../../bot-quiet-result'

/** `question`: on a question asked without waiting, its words without the choices. */
type ReplyPart = { text: string; question?: string }

function questionAskedWithoutWaiting(body: AgentJournalItemBody): string | undefined {
  if (body.kind !== 'message') {
    return undefined
  }
  for (const block of body.blocks) {
    const ask =
      block.type === 'tool-call' ? parseAskFromToolInput(block.name, block.input) : undefined
    if (ask?.replyAsMessage) {
      return ask.questions
        .map(({ question }) => question)
        .join('\n\n')
        .trim()
    }
  }
  return undefined
}

/** The reply as written, less exact copies of a question it holds. */
function joinReplyParts(parts: readonly ReplyPart[]): string {
  const asked = new Set<string>()
  for (const { text, question } of parts) {
    if (question !== undefined) {
      asked.add(text).add(question)
    }
  }
  const sent = new Set<string>()
  return parts
    .filter(({ text, question }) => {
      if (question === undefined) {
        return !asked.has(text)
      }
      const repeated = sent.has(text)
      sent.add(text).add(question)
      return !repeated
    })
    .map(({ text }) => text)
    .join('\n\n')
}

/** A person's message in the turn answers the questions before it, as in the chat's question card. */
function isPersonMessage(body: AgentJournalItemBody): boolean {
  return (
    body.kind === 'message' &&
    body.role === 'user' &&
    body.from?.kind !== 'agent' &&
    !isStructuredAgentSessionCommandEntry(body)
  )
}

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose (or the recovered step's newest raw prose when a post-boundary wakeup ended quietly).
 *  botProse: a bot's answer, all its root prose after the root agent's last non-teardown
 *  tool call (text before a call was commentary; a child's calls run beside the answer; completed
 *  trailing background-task teardown calls are transparent) less quiet-only messages; the newest of
 *  those when nothing else was said, so the turn stays quiet. A question asked without waiting is
 *  never commentary: until a person answers it in the turn, it stays in, wherever it was asked.
 *  toolsRan: work inside the turn, a child's included, may have changed something
 *  (journalItemHasSideEffects); readers use it only for a turn with no answer, so once both answers
 *  are found it may stay false. */
export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string
): { prose: string; botProse: string; toolsRan: boolean } {
  let prose = ''
  let stepProse = ''
  const parts: ReplyPart[] = []
  let hasAnswer = false
  let personSpoke = false
  let settled = false
  let quiet = ''
  let answered = false
  let seen = false
  let toolsRan = false
  let teardown: TaskTeardownSuffix | undefined
  const addPart = (said: string, question?: string): void => {
    parts.push({ text: stripQuietBotMarker(said).trim(), question })
  }
  const addOpenQuestion = (item: AgentJournalRenderItem): void => {
    const question = personSpoke ? undefined : questionAskedWithoutWaiting(item.body)
    const said = question === undefined ? '' : rootAssistantProse(item)
    if (said.trim()) {
      addPart(said, question)
    }
  }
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
    personSpoke ||= isPersonMessage(body)
    if (settled) {
      addOpenQuestion(item)
      continue
    }
    if (!toolsRan) {
      toolsRan = journalItemHasSideEffects(body)
    }
    if (body.kind === 'status') {
      // A silent wakeup after a reply boundary cannot swallow the earlier reply.
      if (
        !hasAnswer &&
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
      addOpenQuestion(item)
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
        const next = hasAnswer ? undefined : extendTaskTeardown(teardown, body)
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
          quiet ||= said
        } else if (teardown?.kind === 'lookup') {
          answered = true
          addOpenQuestion(item)
        } else {
          const question = questionAskedWithoutWaiting(body)
          if (question === undefined || !personSpoke) {
            hasAnswer = true
            addPart(said, question)
          }
        }
      }
    }
    // Every answer is known once a real reply or non-quiet side effect is bounded; a quiet wakeup may sit past a reply boundary.
    settled = answered && Boolean(prose) && (hasAnswer || (toolsRan && !quiet))
  }
  return {
    prose: hasAnswer ? stepProse : prose,
    botProse: joinReplyParts(parts.toReversed()) || quiet,
    toolsRan
  }
}
