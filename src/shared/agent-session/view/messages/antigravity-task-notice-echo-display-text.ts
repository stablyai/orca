// Display projection for Antigravity assistant rows that echoed incoming turns, orchestration mail or task notices.
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import {
  opensWithQuietMarker,
  withoutAntigravityInventedUserTurn
} from './antigravity-invented-user-turn'
import { antigravityMailEchoDisplayText } from './antigravity-mail-echo-display-text'
import { antigravityAssistantMessageText } from './antigravity-orca-context-prefix'
import { cutAntigravityRequestEchoes } from './antigravity-request-echo-cut'
import { SYSTEM_MESSAGE_OPEN, REQUEST_OPEN } from './antigravity-task-notice-parser'
import { unwrapAntigravityTaskNoticeEcho } from './antigravity-task-notice-unwrap'

// The wait marker and the request tag both hold this word, so one scan of a reply gates both cuts.
const REQUEST_WORD = 'USER_REQUEST'

// After `NO_REPLY`, an invented turn can still be arriving, before its tag names the request.
const replyBeforeInventedTurn = (text: string, namesRequest: boolean): string =>
  namesRequest || opensWithQuietMarker(text) ? withoutAntigravityInventedUserTurn(text) : text

function unwrapTaskNoticesAfterCut(
  text: string,
  cut: string | undefined
): string | null | undefined {
  const notice = text.includes(SYSTEM_MESSAGE_OPEN)
    ? unwrapAntigravityTaskNoticeEcho(text)
    : undefined
  return notice !== undefined || cut === undefined ? notice : cut || null
}

/** Raw-text form for hook previews and AI vault snippets: ends the reply before an invented user
 *  turn, cuts echoed turns, then unwraps task notices. */
export function unwrapAntigravityAssistantEchoText(text: string): string | null | undefined {
  const namesRequest = text.includes(REQUEST_WORD)
  const reply = replyBeforeInventedTurn(text, namesRequest)
  const cut =
    namesRequest && reply.includes(REQUEST_OPEN) ? cutAntigravityRequestEchoes(reply) : undefined
  const echo = unwrapTaskNoticesAfterCut(cut ?? reply, cut)
  return echo !== undefined || reply === text ? echo : reply || null
}

export function antigravityAssistantEchoDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  if (!item.itemId.startsWith('legacy:antigravity:')) {
    return undefined
  }
  const { body } = item
  const first =
    body.kind === 'message' && body.role === 'assistant' && body.blocks.length === 1
      ? body.blocks[0]
      : undefined
  if (first?.type !== 'text' || first.presentation !== undefined) {
    return undefined
  }
  const namesRequest = first.text.includes(REQUEST_WORD)
  const reply = replyBeforeInventedTurn(first.text, namesRequest)
  const ended = reply === first.text ? undefined : reply || null
  const hasRequest = namesRequest && reply.includes(REQUEST_OPEN)
  if (
    (!hasRequest && !reply.includes(SYSTEM_MESSAGE_OPEN)) ||
    antigravityAssistantMessageText(item) === null
  ) {
    return ended
  }
  const cut = hasRequest ? cutAntigravityRequestEchoes(reply) : undefined
  const text = cut ?? reply
  if (text.includes(REQUEST_OPEN)) {
    const mail = antigravityMailEchoDisplayText(
      text,
      text.includes(SYSTEM_MESSAGE_OPEN) ? unwrapAntigravityTaskNoticeEcho : undefined
    )
    if (mail !== undefined) {
      return mail
    }
  }
  const echo = unwrapTaskNoticesAfterCut(text, cut)
  return echo !== undefined ? echo : ended
}
