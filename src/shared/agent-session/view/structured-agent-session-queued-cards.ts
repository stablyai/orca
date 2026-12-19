// Derive hold labels on the client; the wire carries queue state, not presentation wording.

import { acpSteerCommandText } from '../requests/acp-command-text'
import { personTypistOf, type PersonTypist } from '../journal/agent-journal-typed-by'
import { agentMessageDisplayText } from './messages/agent-message-display-text'
import { readAutomationRunMessage } from '../../automations/automation-run-message'
import { queuedMessageEditableText } from '../../native-chat/input/queued-messages/queued-message-edit'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../failures/agent-session-failure'
import { agentSessionFailureStatedByRow } from '../failures/agent-session-visible-failures'
import { agentSessionWriteNotDoneParts } from '../failures/agent-session-refusal-notice'
import type { AgentSessionWriteNoticePart } from '../failures/agent-session-write-notice-copy'
import { dispatchWasWithdrawn } from '../requests/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionAttemptFailureParts } from '../failures/structured-agent-session-rejection-words'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { pendingPromptsAllUnanswerableHere } from '../requests/prompts/agent-session-approval-subject'
import type { NativeChatImageRefBlock } from '../../native-chat/native-chat-types'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueuedMessage,
  type AgentSessionQueuePause
} from '../requests/agent-session-queued-message-wire'
import {
  readAgentMessageSource,
  type AgentMessageSource
} from '../journal/agent-session-message-source'
import { normalizeBotItemOwner } from '../../bots/bot-item-owner'
import { handedOffQueuedMessageIds } from './structured-agent-session-draft-hand-off'
import { queuedMessageIsWaitingAgentMail } from './structured-agent-session-waiting-agent-mail'
import {
  NATIVE_CHAT_IMAGE_LABEL_ENGLISH,
  nativeChatImageLabel,
  type NativeChatImageLabelCopy
} from '../../native-chat/attachments/native-chat-image-label'

export type QueuedMessageCardHold =
  /** Plainly queued, also behind an open question: the question already says the agent waits. */
  | 'turn'
  /** The header owns queue-wide pause wording; answering a prompt does not resume draining. */
  | 'queue-paused'
  | 'paused'
  | 'returned'
  /** Still in flight to the host: not editable yet, while Send now and Delete arm for settlement. */
  | 'sending'

export type QueuedMessageCard = Pick<
  AgentSessionQueuedMessage,
  'messageId' | 'position' | 'state' | 'returnedReason' | 'returnedRejection' | 'itemOwner'
> & {
  retryRevision?: string
  writerRetryBlocked?: AgentSessionQueuedMessage['writerRetryBlocked']
  text: string
  displayText?: string
  /** The draft's images, which an edit of its text keeps. */
  images?: readonly NativeChatImageRefBlock[]
  hold: QueuedMessageCardHold
  /** Visible unheld waiting work. */
  resumeEligible?: true
  /** A conversation command such as /compact: it never steers into a running turn. */
  command?: true
  /** The host refuses an edit (a command, an automation's run), so no Edit is offered. */
  notEditable?: true
  /** No send until the agent is idle: a command, or a pick that cannot interrupt the turn. */
  waitsForAgent?: true
  pausedReason?: string
  from?: AgentMessageSource
  /** An automation's run, never the viewer's own message. */
  automationRun?: true
  /** Who typed it on a paired computer; drawn only when not the viewer (`typistOtherThanViewer`). */
  typist?: PersonTypist
  /** The agent this card will run on, when it differs from the one running before it. */
  switchesTo?: string
  waitsForBackgroundTasks?: true
  /** Targets another agent than the chat currently runs; it never steers into a running turn. */
  targetsOtherAgent?: true
  /** This message cannot use the running agent's non-interrupting steering command. */
  interruptsTurn?: true
}

export function queuedMessageCardText(body: AgentSessionQueuedMessage['body']): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

export function queuedMessageCardContent(
  body: AgentSessionQueuedMessage['body'],
  chatAgent: string | undefined
): Pick<QueuedMessageCard, 'text' | 'images' | 'interruptsTurn'> {
  const images = body.blocks.flatMap((block) => (block.type === 'image-ref' ? [block] : []))
  return {
    text: queuedMessageCardText(body),
    ...(images.length > 0 ? { images } : {}),
    ...(chatAgent === 'hermes' && !acpSteerCommandText(body) ? { interruptsTurn: true } : {})
  }
}

/** Agents whose adapter can end just the running turn (`interruptTurn`). */
const TURN_INTERRUPT_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex'])

type QueuedMessageCardSession = {
  queuePaused?: boolean
  agentWorking?: boolean
  /** The next message selected by a live host while only background work is running. */
  nextWhileMonitoring?: string | null
  /** The chat's current agent, used to tag cards that will switch to another agent. */
  chatAgent?: string
  /** Draw a steer on its way into the running turn as the person's message, not as a card. */
  steersInTranscript?: true
}

type QueuePauseCard = Pick<AgentSessionQueuedMessage, 'queuePaused' | 'unattended'>

function queuedMessageShowsQueuePause(message: QueuePauseCard, queuePaused = false): boolean {
  return queuePaused && (message.unattended !== true || message.queuePaused !== false)
}

/** A person's steer the running turn will take in: never a card where the transcript draws it. */
export function queuedMessageSteersIn(
  message: AgentSessionQueuedMessage,
  session: Pick<QueuedMessageCardSession, 'queuePaused' | 'agentWorking'>
): boolean {
  return (
    message.steers === true &&
    !queuedMessageIsWaitingAgentMail(message) &&
    message.state === 'waiting' &&
    !message.paused &&
    session.agentWorking === true &&
    !session.queuePaused
  )
}

/** Hide waiting cards after live submission hand-off to avoid catch-up duplicates; rejected hand-offs restore cards, and returned cards never hide. */
export function projectQueuedMessageCards(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submissions: readonly AgentJournalSubmission[],
  session: QueuedMessageCardSession
): QueuedMessageCard[] {
  const handedOff = handedOffQueuedMessageIds(
    submissions.filter((submission) => submission.dispatchState !== 'rejected')
  )
  const sorted = [...(queuedMessages ?? [])].sort((left, right) => left.position - right.position)
  // Only the queue's next card may interrupt; cards not drawn here (mail, Orca's own sends) count.
  const leading = sorted.find(
    (message) => message.state === 'waiting' && !message.paused && !handedOff.has(message.messageId)
  )?.messageId
  const ordered = sorted
    .filter((message) => !session.steersInTranscript || !queuedMessageSteersIn(message, session))
    // Orca's own sends and automation runs are not the person's, so they wait unseen; one on hold needs the person, so it shows.
    .filter((message) => queuedMessageShowsAsCard(message, session.queuePaused === true))
  // Establish semantic membership before handoff filtering, including during catch-up.
  const { chatAgent } = session
  let agent = chatAgent
  const cards = ordered.map((message) => {
    const resumeEligible = message.state === 'waiting' && !message.paused
    const { targetAgent, returnedRejection, retryRevision, writerRetryBlocked } = message
    const targetsOtherAgent =
      targetAgent !== undefined && chatAgent !== undefined && targetAgent !== chatAgent
    let switchesTo: string | undefined
    if (targetAgent) {
      // Returned/paused cards will not auto-drain ahead of waiting cards, so compare them against chatAgent without advancing the cursor.
      const priorAgent = resumeEligible ? agent : chatAgent
      if (priorAgent !== undefined && targetAgent !== priorAgent) {
        switchesTo = targetAgent
      }
      if (resumeEligible) {
        agent = targetAgent
      }
    }
    const hold: QueuedMessageCardHold =
      message.state === 'returned'
        ? 'returned'
        : message.paused
          ? 'paused'
          : queuedMessageShowsQueuePause(message, session.queuePaused)
            ? 'queue-paused'
            : 'turn'
    const taskWait = targetsOtherAgent && session.nextWhileMonitoring === message.messageId
    const from = readAgentMessageSource(message.body.from)
    const rawOwner = message.itemOwner ?? message.body.itemOwner
    const itemOwner = rawOwner ? normalizeBotItemOwner(rawOwner.botId, rawOwner.name) : null
    const typist = from ? undefined : personTypistOf(message.body.typedBy)
    // A queued automation run reads as its automation, never as the owner's prompt.
    const automated = message.body.origin === 'automation-run'
    const run = automated ? readAutomationRunMessage(message.body.automationRun) : undefined
    const content = queuedMessageCardContent(message.body, chatAgent)
    return {
      messageId: message.messageId,
      position: message.position,
      ...content,
      // Waiting agent mail may go straight to the transcript without rendering a queue card.
      get displayText() {
        return (
          run?.automation.name ??
          (from ? (agentMessageDisplayText(message.body.blocks, from) ?? content.text) : undefined)
        )
      },
      state: message.state,
      hold,
      ...(resumeEligible ? { resumeEligible: true as const } : {}),
      ...(queuedMessageEditableText(message.body) === null ? { notEditable: true as const } : {}),
      ...(message.body.command !== undefined ? { command: true as const } : {}),
      ...((message.body.command !== undefined ||
        (targetsOtherAgent &&
          (message.messageId !== leading || !TURN_INTERRUPT_AGENTS.has(chatAgent ?? '')))) &&
      session.agentWorking
        ? { waitsForAgent: true as const }
        : {}),
      ...(switchesTo !== undefined ? { switchesTo } : {}),
      ...(hold === 'turn' && taskWait ? { waitsForBackgroundTasks: true as const } : {}),
      ...(targetsOtherAgent ? { targetsOtherAgent: true as const } : {}),
      ...(message.pausedReason !== undefined ? { pausedReason: message.pausedReason } : {}),
      ...(message.returnedReason !== undefined ? { returnedReason: message.returnedReason } : {}),
      ...(retryRevision !== undefined ? { retryRevision } : {}),
      ...(writerRetryBlocked !== undefined ? { writerRetryBlocked } : {}),
      ...(returnedRejection !== undefined ? { returnedRejection } : {}),
      ...(from ? { from } : {}),
      ...(itemOwner ? { itemOwner } : {}),
      ...(automated ? { automationRun: true as const } : {}),
      ...(typist ? { typist } : {})
    }
  })
  return cards.filter((card) => card.state === 'returned' || !handedOff.has(card.messageId))
}

export function queuedMessageShowsAsCard(
  message: QueuePauseCard & Pick<AgentSessionQueuedMessage, 'state' | 'paused' | 'body'>,
  queuePaused: boolean
): boolean {
  return (
    message.state === 'returned' ||
    !!message.paused ||
    queuedMessageShowsQueuePause(message, queuePaused) ||
    !ORCA_SENDS.has(message.body.origin)
  )
}

const ORCA_SENDS = new Set<unknown>(['bot-created', 'card-answer', 'took-over', 'automation-run'])

/** Later sends queue behind commands even with follow-ups off; individually held cards do not block them. */
function commandCardWaiting(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined
): boolean {
  return (queuedMessages ?? []).some(
    (message) =>
      message.state === 'waiting' && !message.paused && message.body.command !== undefined
  )
}

/** Sends queue behind a waiting command even with follow-ups off; prompts no one here can answer would strand the queue, so then a send starts a turn. */
export function structuredAgentSessionQueueEnabled(
  queueFollowUps: boolean,
  session: { queuedMessages?: readonly AgentSessionQueuedMessage[] | null },
  prompts: readonly { body: AgentJournalItemBody }[]
): boolean {
  return (
    (queueFollowUps || commandCardWaiting(session.queuedMessages)) &&
    !pendingPromptsAllUnanswerableHere(prompts)
  )
}

/** A send's alternate (Cmd/Ctrl+Enter, the phone's hold menu) does the other thing, only while the agent works and no Stop is ending its turn. */
export function structuredAgentSessionFollowUpsQueue(
  followUpsQueue: boolean,
  send: { alternate?: boolean; isWorking: boolean; stopping: boolean }
): boolean {
  return send.alternate && send.isWorking && !send.stopping ? !followUpsQueue : followUpsQueue
}

/** A returned card, or one whose own send failed, needs the person; the rest wait their turn. */
export function queuedMessageCardNeedsAttention(
  card: Pick<QueuedMessageCard, 'state' | 'pausedReason'>
): boolean {
  return card.state === 'returned' || card.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED
}

/** Offer Resume only while the queue pause holds a card it could actually send, or another agent's
 *  waiting mail the transcript draws instead of a card. */
export function queuedMessagesQueuePause(
  cards: readonly QueuedMessageCard[],
  queuePause: AgentSessionQueuePause | null,
  agentMailWaiting = false
): AgentSessionQueuePause | null {
  return agentMailWaiting || cards.some((card) => card.resumeEligible) ? queuePause : null
}

const canSendQueuedHead = (
  card: Pick<QueuedMessageCard, 'hold' | 'command' | 'targetsOtherAgent'>
): boolean =>
  card.hold !== 'paused' && card.hold !== 'returned' && !card.command && !card.targetsOtherAgent

/** Steer moves turn-waiting cards mid-turn, even during queue pause; returned/individually held cards use Send, commands, cross-agent and interrupting cards never steer. */
export const queuedMessageCardSteers = (
  card: Pick<QueuedMessageCard, 'hold' | 'command' | 'targetsOtherAgent' | 'interruptsTurn'>
): boolean => canSendQueuedHead(card) && !card.interruptsTurn

/** The first eligible waiting card that will move the chat to another agent, or null. */
export function queuedAgentSwitch(
  cards: readonly QueuedMessageCard[]
): { agent: string; messageId: string } | null {
  const match = cards.find((card) => card.resumeEligible && card.switchesTo !== undefined)
  return match?.switchesTo ? { agent: match.switchesTo, messageId: match.messageId } : null
}

/** The shortcut sends only the head. A live non-interrupting steer requires a steerable head; idle or interrupting sends do not. */
export function headSendableQueuedMessageCard(
  cards: readonly QueuedMessageCard[],
  agentWorking: boolean,
  steerInterrupts = false
): QueuedMessageCard | null {
  const head = cards[0]
  const eligible = agentWorking && !steerInterrupts ? queuedMessageCardSteers : canSendQueuedHead
  return head && eligible(head) && queuedMessageCardOffersSend(head, agentWorking) ? head : null
}

/** A card's own Send: never for a command waiting on the agent, and an automation run's only while
 *  the agent is idle, where Send starts its own turn instead of joining the running one. */
export const queuedMessageCardOffersSend = (
  card: Pick<QueuedMessageCard, 'waitsForAgent' | 'automationRun'>,
  agentWorking: boolean
): boolean => !card.waitsForAgent && !(agentWorking && card.automationRun)

/** The card's line: its text, or for a card of images alone, the image's name or their count. */
export function queuedMessageCardLine(
  card: Pick<QueuedMessageCard, 'text' | 'images' | 'displayText'>,
  copy: NativeChatImageLabelCopy = NATIVE_CHAT_IMAGE_LABEL_ENGLISH
): string {
  const images = card.images ?? []
  const text = card.displayText ?? card.text
  if (text.trim() || images.length === 0) {
    return text
  }
  return images.length === 1
    ? nativeChatImageLabel(images[0], copy)
    : copy.imageCount(images.length)
}

/** A returned card's words: a Stop withdrawal is not a send failure; the card's own Send is the retry, so failure words leave sending again out. */
export function queuedMessageReturnedNotice(
  card: Pick<QueuedMessageCard, 'returnedReason' | 'returnedRejection'>,
  agentName: string | undefined,
  statedFailures: readonly AgentSessionFailureFact[]
): 'withdrawn' | AgentSessionWriteNoticePart[] | null {
  // Read exactly as a rejected submission: the typed fact decides, the reason is the fallback.
  const reason = card.returnedReason ?? null
  const rejection = card.returnedRejection
  // Saved uncertainty keeps its card and actions without a delivery warning.
  if (rejection?.kind === 'unconfirmed') {
    return null
  }
  if (agentSessionFailureStatedByRow(rejection, statedFailures)) {
    return agentSessionWriteNotDoneParts('send')
  }
  if (dispatchWasWithdrawn({ dispatchState: 'rejected', reason, rejection })) {
    return 'withdrawn'
  }
  return structuredAgentSessionAttemptFailureParts(
    { kind: 'rejected', reason },
    { agentName, retryControl: true },
    readWholeAgentSessionFailureFact(rejection)
  )
}
