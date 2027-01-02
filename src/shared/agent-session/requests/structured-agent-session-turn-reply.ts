import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { isAgentSessionReplyBoundaryFrame } from '../journal/agent-session-reply-boundary'
import { plainReplyText } from '../../native-chat/transcript/folding/native-chat-repeated-bot-answer'
import { isWordlessProviderFrame } from '../../native-chat/transcript/notices/native-chat-provider-frame-summary'
import { parseAskFromToolInput } from '../../native-chat/input/native-chat-ask'
import { rootAssistantProse } from './structured-agent-session-latest-request'
import { journalItemHasSideEffects } from './tool-call-side-effects'
import { extendTaskTeardown, type TaskTeardownSuffix } from './turn-reply-task-teardown'
import { BOT_QUIET_MARKER, isQuietBotResult, stripQuietBotMarker } from '../../bot-quiet-result'

/** `question`: on a question asked without waiting, its words without the choices. */
type ReplyPart = { text: string; question?: string }

const LAST_MARKER_LINE = new RegExp(`\\n${BOT_QUIET_MARKER}(?:\\r?\\n[ \\t]*)*$`)

/** Joining blocks inserts line breaks. A marker in its own block cannot silence another block. */
function markedSummary(item: AgentJournalRenderItem, said: string, question?: string): boolean {
  if (
    question !== undefined ||
    item.shortened ||
    item.body.kind !== 'message' ||
    !LAST_MARKER_LINE.test(said)
  ) {
    return false
  }
  const last = item.body.blocks.findLast((block) => block.type === 'text')
  return !!last && LAST_MARKER_LINE.test(last.text) && !isQuietBotResult(last.text)
}

export function questionAskedWithoutWaiting(body: AgentJournalItemBody): string | undefined {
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

function plainReply(
  item: AgentJournalRenderItem,
  proseOf: typeof rootAssistantProse
): string | undefined {
  return item.body.kind === 'message' && !item.shortened && proseOf(item)
    ? plainReplyText(item.body.blocks)
    : undefined
}

/** A wakeup can repeat a reply word for word; only thinking and undrawn rows may stand beside the
 *  boundary between the two, as in the transcript fold (`repeatedAfterBoundary`). */
function repeatedAfterReplyBoundary(
  items: readonly AgentJournalRenderItem[],
  index: number,
  turnItemId: string,
  proseOf: typeof rootAssistantProse
): boolean {
  const text = plainReply(items[index]!, proseOf)
  if (text === undefined) {
    return false
  }
  let crossed = false
  for (let at = index + 1; at < items.length; at += 1) {
    const item = items[at]!
    const { body, turnScope } = item
    if (body.kind === 'status' && isWordlessProviderFrame(body)) {
      crossed ||=
        isRootAgentJournalItem(item) && isAgentSessionReplyBoundaryFrame(body.providerFrame)
    } else if (body.kind !== 'message' || body.role !== 'reasoning') {
      return (
        crossed &&
        turnScope?.kind === 'turn' &&
        turnScope.turnItemId === turnItemId &&
        plainReply(item, proseOf) === text
      )
    }
  }
  return false
}

/** What a turn's end tells the request it answered, in one pass back over its rows. prose: its newest
 *  root prose (or the recovered step's newest raw prose when a post-boundary wakeup ended quietly).
 *  botProse: a bot's answer, all its root prose after the root agent's last non-teardown
 *  tool call (text before a call was commentary; a child's calls run beside the answer; completed
 *  trailing background-task teardown calls are transparent) less quiet-only messages; the newest of
 *  those when nothing else was said, so the turn stays quiet. An exact repeat across a reply
 *  boundary counts once. A question asked without waiting is
 *  never commentary: it stays in, wherever it was asked.
 *  markedBotReply: the original text if one marked message accounts for the entire answer.
 *  toolsRan: work inside the turn, a child's included, may have changed something
 *  (journalItemHasSideEffects); readers use it only for a turn with no answer, so once both answers
 *  are found it may stay false.
 *  proseOf: how a row's prose is read; a reader that draws pages keeps their directives. */
export function structuredAgentSessionTurnReply(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string,
  proseOf = rootAssistantProse
): { prose: string; botProse: string; toolsRan: boolean; markedBotReply?: string } {
  let prose = ''
  let stepProse = ''
  const parts: ReplyPart[] = []
  let hasAnswer = false
  let markedBotReply: string | undefined
  let settled = false
  let quiet = ''
  let answered = false
  let seen = false
  let toolsRan = false
  let teardown: TaskTeardownSuffix | undefined
  const addPart = (said: string, question?: string): void => {
    parts.push({ text: stripQuietBotMarker(said).trim(), question })
  }
  const addQuestion = (item: AgentJournalRenderItem): void => {
    const question = questionAskedWithoutWaiting(item.body)
    const said = question === undefined ? '' : proseOf(item)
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
    if (settled) {
      addQuestion(item)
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
      addQuestion(item)
      if (!prose) {
        const said = proseOf(item)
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
      const said = proseOf(item)
      if (said.trim()) {
        prose ||= said
        stepProse ||= said
        if (isQuietBotResult(said)) {
          quiet ||= said
        } else if (teardown?.kind === 'lookup') {
          answered = true
          addQuestion(item)
        } else {
          // A later copy skipped as commentary was never sent, so this one still counts.
          if (!hasAnswer || !repeatedAfterReplyBoundary(items, index, turnItemId, proseOf)) {
            const question = questionAskedWithoutWaiting(body)
            if (!hasAnswer && !quiet && markedSummary(item, said, question)) {
              markedBotReply = said
            }
            addPart(said, question)
          }
          hasAnswer = true
        }
      }
    }
    // Every answer is known once a real reply or non-quiet side effect is bounded; a quiet wakeup may sit past a reply boundary.
    settled = answered && Boolean(prose) && (hasAnswer || (toolsRan && !quiet))
  }
  return {
    prose: hasAnswer ? stepProse : prose,
    botProse: joinReplyParts(parts.toReversed()) || quiet,
    toolsRan,
    ...(markedBotReply && parts.length === 1 ? { markedBotReply } : {})
  }
}
