// Derive hold labels on the client; the wire carries queue state, not presentation wording.

import { acpSteerCommandText } from '../requests/acp-command-text'
import { personTypistOf, type PersonTypist } from '../journal/agent-journal-typed-by'
import { agentMessageDisplayText } from './messages/agent-message-display-text'
import {
  ORCA_SENDS,
  orcaSendText,
  queuedMessageEditableText
} from '../../native-chat/input/queued-messages/queued-message-edit'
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
import { normalizeBotItemOwner } from '../../bots/items/bot-item-owner'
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
  /** A send of Orca's own, automation runs included; `text` is only what it names. */
  orca?: AgentSessionQueuedMessage['body']['origin']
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

export function queuedMessageCardContent(
  body: AgentSessionQueuedMessage['body'],
  chatAgent: string | undefined
): Pick<QueuedMessageCard, 'text' | 'images' | 'interruptsTurn'> {
  const images = body.blocks.flatMap((block) => (block.type === 'image-ref' ? [block] : []))
  return {
    text: body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'),
    ...(images.length > 0 ? { images } : {}),
    ...(chatAgent === 'hermes' && !acpSteerCommandText(body) ? { interruptsTurn: true } : {})
  }
}

/** Agents whose adapter can end just the running turn (`interruptTurn`). */
const TURN_INTERRUPT_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex'])

/** Whether a person can end the running turn for a message. */
export const agentInterruptsForMessage = (agent: string): boolean =>
  TURN_INTERRUPT_AGENTS.has(agent)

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

type QueuePauseCard = Pick<AgentSessionQueuedMessage, 'queuePaused' | 'unattended' | 'limitHeld'>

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

/** Reads each card's agent switch in queue order. Mail, bot items and Orca's own sends offer no stop,
 *  so the first other card that switches states it again, with the wait of a held one ahead of it. */
function queuedSwitchReader(
  chatAgent: string | undefined,
  held: AgentSessionQueuedMessage | undefined
) {
  const switches = (target: string | undefined): boolean =>
    target !== undefined && chatAgent !== undefined && target !== chatAgent
  let agent = chatAgent
  let statedAgent = chatAgent
  let unstatedWaitFrom = held && switches(held.targetAgent) ? held.position : Infinity
  return (message: AgentSessionQueuedMessage, resumeEligible: boolean, offersStop: boolean) => {
    const target = message.targetAgent
    const switching = switches(target)
    const states = resumeEligible && offersStop
    // Returned and paused cards do not advance the queue's agent.
    const priorAgent = resumeEligible ? agent : chatAgent
    const differs = target !== priorAgent || (states && target !== statedAgent)
    const switchesTo = target && priorAgent !== undefined && differs ? target : undefined
    if (target && resumeEligible) {
      agent = target
      statedAgent = offersStop ? target : statedAgent
    }
    const statesWait = states && switching && message.position >= unstatedWaitFrom
    if (statesWait) {
      unstatedWaitFrom = Infinity
    }
    return { switching, switchesTo, heldSwitch: switching && (message === held || statesWait) }
  }
}

/** Hide waiting cards after live submission hand-off to avoid catch-up duplicates; rejected hand-offs restore cards, and returned cards never hide. */
export function projectQueuedMessageCards(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submitted: readonly AgentJournalSubmission[],
  session: QueuedMessageCardSession
): QueuedMessageCard[] {
  if (queuedMessages == null || queuedMessages.length === 0) {
    return []
  }
  const handedOff = handedOffUnlessRefused(submitted)
  const sorted = [...queuedMessages].sort((left, right) => left.position - right.position)
  // Only the queue's next card may interrupt; cards not drawn here (mail, Orca's own sends) count.
  const leading = sorted.find(
    (message) => message.state === 'waiting' && !message.paused && !handedOff.has(message.messageId)
  )?.messageId
  const ordered = sorted
    .filter((message) => !session.steersInTranscript || !queuedMessageSteersIn(message, session))
    // Orca's own sends and automation runs are not the person's, so they wait unseen; one on hold needs the person, so it shows.
    .filter((message) => queuedMessageShowsAsCard(message, session.queuePaused === true))
  // Establish semantic membership before handoff filtering, including during catch-up.
  const readSwitch = queuedSwitchReader(
    session.chatAgent,
    sorted.find((message) => message.messageId === session.nextWhileMonitoring)
  )
  const cards = ordered.map((message) => {
    const resumeEligible = message.state === 'waiting' && !message.paused
    const from = readAgentMessageSource(message.body.from)
    const isMail = resumeEligible && from !== undefined && message.body.command === undefined
    const rawOwner = message.itemOwner ?? message.body.itemOwner
    const itemOwner = rawOwner ? normalizeBotItemOwner(rawOwner.botId, rawOwner.name) : null
    const orcaText = orcaSendText(message.body)
    const { switching, switchesTo, heldSwitch } = readSwitch(
      message,
      resumeEligible,
      !isMail && !itemOwner && orcaText === undefined
    )
    const hold: QueuedMessageCardHold =
      message.state === 'returned'
        ? 'returned'
        : message.paused
          ? 'paused'
          : queuedMessageShowsQueuePause(message, session.queuePaused)
            ? 'queue-paused'
            : 'turn'
    const taskWait = hold === 'turn' && heldSwitch
    const typist = from ? undefined : personTypistOf(message.body.typedBy)
    const content = queuedMessageCardContent(message.body, session.chatAgent)
    return {
      messageId: message.messageId,
      position: message.position,
      ...content,
      ...(orcaText === undefined ? {} : { text: orcaText, orca: message.body.origin }),
      // Waiting agent mail may go straight to the transcript without rendering a queue card.
      get displayText() {
        return from && orcaText === undefined
          ? (agentMessageDisplayText(message.body.blocks, from) ?? content.text)
          : undefined
      },
      state: message.state,
      hold,
      ...(resumeEligible ? { resumeEligible: true as const } : {}),
      ...(queuedMessageEditableText(message.body) === null ? { notEditable: true as const } : {}),
      ...(message.body.command !== undefined ? { command: true as const } : {}),
      ...(taskWait ||
      (message.body.command !== undefined && session.agentWorking) ||
      (switching &&
        (session.agentWorking || session.nextWhileMonitoring != null) &&
        (message.messageId !== leading || !TURN_INTERRUPT_AGENTS.has(session.chatAgent ?? '')))
        ? { waitsForAgent: true as const }
        : {}),
      ...(switchesTo !== undefined ? { switchesTo } : {}),
      ...(taskWait ? { waitsForBackgroundTasks: true as const } : {}),
      ...(switching ? { targetsOtherAgent: true as const } : {}),
      ...(message.pausedReason !== undefined ? { pausedReason: message.pausedReason } : {}),
      ...(message.returnedReason !== undefined ? { returnedReason: message.returnedReason } : {}),
      ...(message.returnedRejection !== undefined
        ? { returnedRejection: message.returnedRejection }
        : {}),
      ...(from ? { from } : {}),
      ...(itemOwner ? { itemOwner } : {}),
      ...(message.body.origin === 'automation-run' ? { automationRun: true as const } : {}),
      ...(typist ? { typist } : {})
    }
  })
  return cards.filter((card) => card.state === 'returned' || !handedOff.has(card.messageId))
}

function handedOffUnlessRefused(submitted: readonly AgentJournalSubmission[]): ReadonlySet<string> {
  return handedOffQueuedMessageIds(
    submitted.length === 0 ? submitted : submitted.filter((row) => row.dispatchState !== 'rejected')
  )
}

/** Every message still to be sent or settled: the cards, and waiting sends of Orca's that draw none. */
export function heldQueuedMessageIds(
  cards: readonly Pick<QueuedMessageCard, 'messageId'>[],
  queuedMessages: readonly Pick<AgentSessionQueuedMessage, 'messageId' | 'state'>[] | null,
  submitted: readonly AgentJournalSubmission[]
): ReadonlySet<string> {
  const held = new Set(cards.map((card) => card.messageId))
  const waiting = queuedMessages?.filter((message) => message.state === 'waiting') ?? []
  if (waiting.some((message) => !held.has(message.messageId))) {
    const handedOff = handedOffUnlessRefused(submitted)
    for (const { messageId } of waiting) {
      if (!handedOff.has(messageId)) {
        held.add(messageId)
      }
    }
  }
  return held
}

export function queuedMessageShowsAsCard(
  message: QueuePauseCard & Pick<AgentSessionQueuedMessage, 'state' | 'paused' | 'body'>,
  queuePaused: boolean
): boolean {
  return (
    message.state === 'returned' ||
    !!message.paused ||
    queuedMessageShowsQueuePause(message, queuePaused || message.limitHeld) ||
    !ORCA_SENDS.has(message.body.origin)
  )
}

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
  const fact = readWholeAgentSessionFailureFact(rejection)
  if (fact?.kind === 'notSignedIn' && !fact.agent) {
    return reason?.trim()
      ? structuredAgentSessionAttemptFailureParts(
          { kind: 'rejected', reason },
          { retryControl: true }
        )
      : structuredAgentSessionAttemptFailureParts(
          { kind: 'rejected', reason: null },
          { retryControl: true },
          fact
        )
  }
  return structuredAgentSessionAttemptFailureParts(
    { kind: 'rejected', reason },
    { agentName, retryControl: true },
    fact
  )
}
