// One-line timeline rows (item lines, an agent's update or start, Handed to, waits, automation runs,
// Memory updated, pull request lines) sit close where two meet, on the desktop and the phone alike;
// anything else (a bubble, the agent's words, a turn's bar or diff, a boxed card) keeps the
// transcript's row gap. This is the one place that says which rows are one-line rows.
import type { NativeChatMessage, NativeChatTextBlock } from '../../native-chat-types'
import { botItemNoteIsQuiet } from '../../../bots/items/bot-item-note-lines'
import { rowDrawsNothing } from '../../../bots/items/bot-item-note-runs'
import {
  nativeChatBotCardOf,
  nativeChatBotMessageCardOf,
  type NativeChatBotCardKind
} from '../../bot-cards/native-chat-bot-card-kind'
import { nativeChatNoticeBlock } from '../notices/native-chat-notice'
import { PULL_REQUEST_EVENT_PRESENTATION } from '../notices/native-chat-pull-request-event'
import { MCP_SERVERS_PRESENTATION } from '../notices/mcp-servers-notice'
import { AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION } from '../../../agent-session/journal/agent-session-hook-outcome'
import { PI_GOAL_EVENT_PRESENTATION } from '../notices/pi-goal-event'
import { CODEX_BROWSER_COMPLETION_PRESENTATION } from '../../../agent-session/journal/codex-browser-completion'

export type NativeChatActivityEdges = { top: boolean; bottom: boolean }

const NO_EDGES: NativeChatActivityEdges = { top: false, bottom: false }
const BOTH_EDGES: NativeChatActivityEdges = { top: true, bottom: true }

/** Whether a row's first and last drawn things are one-line rows. A note draws its quiet lines first
 *  and the owner's comments after them, as messages. */
export function nativeChatActivityEdges(message: NativeChatMessage): NativeChatActivityEdges {
  const note = message.botItemNote
  if (note) {
    return botItemNoteIsQuiet(note)
      ? BOTH_EDGES
      : { top: note.entries.some((entry) => entry.event === 'status'), bottom: false }
  }
  return nativeChatMessageDrawsOneLineRow(message) ? BOTH_EDGES : NO_EDGES
}

/** Cards drawn as one line; the other kinds are boxed cards. */
const ONE_LINE_CARDS: ReadonlySet<NativeChatBotCardKind> = new Set([
  'memoryUpdated',
  'botRequest',
  'sentSessionRequest',
  'toolAdded'
])

export function nativeChatMessageDrawsOneLineRow(message: NativeChatMessage): boolean {
  if (
    message.automationSaved ||
    message.automationRunNotStarted ||
    message.waitEnded ||
    (message.role === 'user' && message.automationRun)
  ) {
    return true
  }
  const card = nativeChatBotMessageCardOf(message)
  if (card) {
    return ONE_LINE_CARDS.has(card.kind)
  }
  const notice = message.role === 'system' ? nativeChatNoticeBlock(message.blocks) : undefined
  if (notice) {
    return noticeDrawsOneLine(notice)
  }
  // Item mail draws nothing, so it is no update row.
  return (
    message.from !== undefined &&
    (message.role === 'user' || message.agentStart === true) &&
    !rowDrawsNothing(message)
  )
}

function noticeDrawsOneLine(notice: NativeChatTextBlock): boolean {
  const card = nativeChatBotCardOf(notice)
  return card
    ? ONE_LINE_CARDS.has(card.kind)
    : notice.automationResult !== undefined ||
        notice.botContext !== undefined ||
        notice.tidyUp !== undefined ||
        notice.presentation === PULL_REQUEST_EVENT_PRESENTATION ||
        notice.presentation === CODEX_BROWSER_COMPLETION_PRESENTATION ||
        notice.presentation === PI_GOAL_EVENT_PRESENTATION ||
        notice.presentation === MCP_SERVERS_PRESENTATION ||
        notice.presentation === AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION
}
