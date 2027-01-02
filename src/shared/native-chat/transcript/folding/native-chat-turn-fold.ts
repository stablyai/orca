// Derive settled-turn answers from the last assistant prose or system failure, plus the first reply after a steer, prose before a steer, Stop-hook send-back, question or another reply, and a words reply right before an advisor card; the journal has no answer marker.
// Earlier work/recovered errors fold behind that answer, while failed turns end visibly on their error, under the words it cut short.
// A failed call the agent went silent after stays visible below its words.
// Failed hooks never fail the turn: those that end it stay visible below the answer, earlier ones fold as work.

import { AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION } from '../../../agent-session/conversation-context/agent-session-compaction'
import { AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION } from '../../../agent-session/journal/agent-session-hook-outcome'
import { AGENT_SESSION_GOAL_CHECK_PRESENTATION } from '../../../agent-session/thread-goals/agent-session-goal-check-display'
import { NATIVE_CHAT_GOAL_CHECK_SUMMARY } from '../turns/native-chat-thread-goal-rows'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '../../../agent-session/lifecycle/stopping/agent-session-orca-stop'
import {
  AGENT_SESSION_DELEGATED_PROMPT_PRESENTATION,
  AGENT_SESSION_TURN_NOTICE_PRESENTATION
} from '../../../agent-session/journal/agent-session-turn-notice'
import { agentJournalToolCallLifecycle } from '../../../agent-session/journal/agent-journal-tool-call-lifecycle'
import { repeatedAfterBoundary } from './native-chat-repeated-bot-answer'
import {
  isAgentSessionReplyBoundaryBlock,
  isAgentSessionWakeupBoundaryBlock
} from '../../../agent-session/journal/agent-session-reply-boundary'
import { isQuietBotResult } from '../../../bot-quiet-result'
import { withoutCardAnswerSteers } from './native-chat-card-answer-steers'
import { reportBeforeMarker } from './native-chat-report-before-marker'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../notices/native-chat-notice'
import {
  deriveNativeChatRowContent,
  nativeChatRowRendersContent
} from '../row-content/native-chat-row-content'
import { isNativeChatNarration } from '../row-content/native-chat-narration'
import { isStoppedBeforeStartBlock } from '../pending-sends/native-chat-stopped-before-start'
import { nativeChatRowRendersProse } from './native-chat-trailing-run'
import { isGeneratedImageOperation, isImageOperation } from '../images/native-chat-generated-image'
import { pairToolBlocks } from '../../tools/native-chat-tool-pairs'
import {
  normalizeBackgroundTaskKind,
  normalizeBackgroundTaskState
} from '../../input/task-lists/native-chat-background-task-row'
import {
  asyncAskOptionReplies,
  hasNativeChatAskCall
} from '../../input/questions/native-chat-ask-row'
import type { NativeChatResolvedPrompt } from '../../input/questions/native-chat-resolution-receipt'
import {
  isBackgroundTaskBlock,
  isInterruptedStatusMessage,
  isToolCallBlock,
  isSubagentGroupBlock,
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage,
  type NativeChatRole
} from '../../native-chat-types'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import type { NativeChatMcpAppRef } from '../../mcp-apps/native-chat-mcp-app'

/** Each surface supplies its own row-content results so folding sees exactly the prose it renders. */
export type NativeChatTurnFoldRow = {
  goalCheckAnswer?: boolean
  /** The turn this row belongs to; undefined before the first user message. */
  turnKey: string | undefined
  role: NativeChatRole
  /** Whether the row draws prose — the only thing that can be an answer. */
  rendersProse: boolean
  /** Invisible rows cannot justify a disclosure: they hide nothing. */
  draws: boolean
  /** Spawn/task rows outlive their turn and may be the only outcome report; never fold them. */
  outlivesTurn: boolean
  /** Background task rows do not stand as post-reply work in answer detection. */
  backgroundTask?: boolean
  commandFailedAt?: number
  saidAt?: number
  /** System failures compete as final answers so failed turns end on visible errors. */
  reportsFailure: boolean
  /** Plans and turn notices remain visible independently of the agent's answer. */
  explainsTurn: boolean
  /** A person's steer, a delegated prompt or a Stop hook's send-back interrupts the turn, so the prose before this row is an answer too. */
  endsAnswer: boolean
  /** A person's message inside a turn it did not open; the agent's next reply answers it. */
  steersTurn?: boolean
  /** An advisor card can land mid-run, so it marks only a reply drawn right before it that no work followed. */
  endsWordsReply: boolean
  /** The row puts a question to the person, who answers from the words that led up to it. */
  asks: boolean
  /** The parts a card's reply can hold when it picks options of this row's async questions. */
  optionReplies?: readonly string[]
  userText?: string
  /** How an agent's spoken reply ends; a row draws its tool calls after its words, so `work` means work followed them. */
  replyEnd: 'words' | 'work' | undefined
  /** Words to the person stored as reasoning: never the turn's answer, but kept after a steer or before a question. */
  narrates?: boolean
  replyBoundary?: boolean
  botReply?: NativeChatMessage
  quietMarker?: boolean
  /** A hook failed; it reports on the turn without ending it. */
  failedHook: boolean
  /** Whether the row's last tool call failed on its own rather than being stopped; undefined without a call. */
  lastCallFailed?: boolean
  /** A terminal transcript's record that the person stopped the agent. */
  interruptsTurn?: boolean
}

type TurnFoldRowFacts = NativeChatTurnFoldRow & { mcpApps?: readonly NativeChatMcpAppRef[] }

const rowFacts = new WeakMap<NativeChatMessage, TurnFoldRowFacts>()

/** Hosts store a failed hook as a red row carrying the hook's frame; the turn itself completed. */
function isFailedHookBlock(block: NativeChatBlock): boolean {
  const frame = block.type === 'text' && block.tone === 'error' ? block.providerFrame : undefined
  return (
    (frame?.provider === 'codex' && frame.kind === 'notification:hook/completed') ||
    (frame?.provider === 'claude' && frame.kind === 'message:system:hook_response')
  )
}

/** A failure about a reply that finished (calls it could not check) explains the turn like Orca's
 *  stop row: it stays visible and leaves that reply the turn's answer. */
function reportsOnFinishedReply(block: NativeChatBlock): boolean {
  return block.type === 'text' && block.failure?.kind === 'permissionCheckUnavailable'
}

/** A command that finished or was stopped is a step of its turn; one still running or lost has no outcome there. */
export function finishedBackgroundCommand(block: NativeChatBlock): boolean {
  if (!isBackgroundTaskBlock(block) || normalizeBackgroundTaskKind(block.kind) !== 'command') {
    return false
  }
  const state = normalizeBackgroundTaskState(block.state)
  return state === 'done' || state === 'idle'
}

/** Whether a row stays outside its closed turn, and the latest end time when only failed command(s) keep it out. */
function rowTaskPersistence(message: NativeChatMessage): {
  outlivesTurn: boolean
  backgroundTask: boolean
  commandFailedAt?: number
} {
  let outlivesTurn = isNativeChatOrcaCard(message)
  let backgroundTask = false
  let nonFailedOutlives = outlivesTurn
  let failedAt: number | undefined
  for (const block of message.blocks) {
    if (isSubagentGroupBlock(block) || isStoppedBeforeStartBlock(block)) {
      outlivesTurn = nonFailedOutlives = true
    } else if (isBackgroundTaskBlock(block)) {
      backgroundTask = true
      if (!finishedBackgroundCommand(block)) {
        outlivesTurn = true
        if (
          normalizeBackgroundTaskKind(block.kind) === 'command' &&
          normalizeBackgroundTaskState(block.state) === 'blocked' &&
          block.settledAt !== undefined
        ) {
          failedAt = failedAt === undefined ? block.settledAt : Math.max(failedAt, block.settledAt)
        } else {
          nonFailedOutlives = true
        }
      }
    }
  }
  return { outlivesTurn, backgroundTask, commandFailedAt: nonFailedOutlives ? undefined : failedAt }
}

function lastCallFailed(tools: readonly NativeChatBlock[]): boolean | undefined {
  const last = pairToolBlocks(tools).findLast(({ call }) => call !== undefined)
  if (!last?.call) {
    return undefined
  }
  const lifecycle = agentJournalToolCallLifecycle(last.call)
  return lifecycle === 'failed' || (lifecycle !== 'interrupted' && last.result?.isError === true)
}

/** How the fold reads a transcript row, with the same derivation the row renders from. */
export function nativeChatTurnFoldRow(
  message: NativeChatMessage,
  turnKey: string | undefined,
  receipt: NativeChatResolvedPrompt | undefined,
  botAnswer = false,
  /** Whether this surface draws an MCP App now; one it doesn't draw leaves its call to fold like any other. */
  showsMcpApp?: (app: NativeChatMcpAppRef) => boolean
): NativeChatTurnFoldRow {
  let facts = rowFacts.get(message)
  if (!facts) {
    facts = deriveTurnFoldRow(message, undefined, false)
    rowFacts.set(message, facts)
  }
  // An MCP App on screen is the call's result the person works in, so it stays out of the fold.
  const showsApp = showsMcpApp !== undefined && facts.mcpApps?.some(showsMcpApp) === true
  const replyEnd = showsApp ? undefined : facts.replyEnd
  const botReply = botAnswer && replyEnd !== undefined ? message : undefined
  const quietMarker =
    botReply !== undefined &&
    (facts.quietMarker ??= isQuietBotResult(deriveNativeChatRowContent(message.blocks).markdown))
  return {
    ...facts,
    outlivesTurn: facts.outlivesTurn || showsApp,
    commandFailedAt: showsApp ? undefined : facts.commandFailedAt,
    replyEnd,
    turnKey,
    // An opener keys its own turn, so another key means the message joined a running one.
    steersTurn:
      message.role === 'user' &&
      facts.endsAnswer &&
      turnKey !== undefined &&
      turnKey !== message.id,
    botReply,
    quietMarker,
    draws: receipt !== undefined || facts.draws,
    asks: receipt?.kind === 'question' || facts.asks
  }
}

function deriveTurnFoldRow(
  message: NativeChatMessage,
  turnKey: string | undefined,
  hasReceipt: boolean
): TurnFoldRowFacts {
  const content = deriveNativeChatRowContent(message.blocks)
  const mcpApps = message.blocks.flatMap((block) =>
    isToolCallBlock(block) && block.mcpApp ? [block.mcpApp] : []
  )
  const facts = {
    goalCheckAnswer: message.goalCheckAnswer === true,
    turnKey,
    role: message.role,
    rendersProse: nativeChatRowRendersProse(message) && !message.blocks.some(isImageOperation),
    draws:
      hasReceipt || isNativeChatOrcaCard(message) || nativeChatRowRendersContent(message.blocks),
    // Use raw roster blocks: empty rosters render no block, making their plain-text twin the sole spawn record.
    ...rowTaskPersistence(message),
    saidAt: message.timestamp ?? undefined,
    // A row about Orca's own stop is stored red for clients that predate it; it reports no failure.
    reportsFailure: message.blocks.some(
      (block) =>
        block.type === 'text' &&
        (block.tone === 'error' || block.failure?.kind === 'usageLimitReached') &&
        block.presentation !== AGENT_SESSION_ORCA_STOP_PRESENTATION &&
        !reportsOnFinishedReply(block) &&
        !isFailedHookBlock(block)
    ),
    explainsTurn:
      message.blocks.some(
        (block) =>
          block.type === 'text' &&
          (block.presentation === 'plan-document' ||
            block.presentation === 'compaction' ||
            block.presentation === AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION ||
            block.presentation === AGENT_SESSION_ORCA_STOP_PRESENTATION ||
            block.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION ||
            block.presentation === AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION ||
            block.presentation === AGENT_SESSION_DELEGATED_PROMPT_PRESENTATION ||
            block.presentation === AGENT_SESSION_GOAL_CHECK_PRESENTATION ||
            block.presentation === NATIVE_CHAT_GOAL_CHECK_SUMMARY ||
            reportsOnFinishedReply(block))
      ) ||
      (message.blocks.some(isGeneratedImageOperation) &&
        message.blocks.some((block) => block.type === 'image-ref')),
    narrates: isNativeChatNarration(message),
    replyBoundary: message.blocks.some(isAgentSessionWakeupBoundaryBlock),
    // Another agent's message and an orphaned tool result are work inside the turn, not a person's boundary.
    endsAnswer:
      (message.role === 'user' && message.from === undefined && content.tools.length === 0) ||
      message.blocks.some(
        (block) =>
          isAgentSessionReplyBoundaryBlock(block) ||
          (block.type === 'text' &&
            (block.presentation === AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION ||
              block.presentation === AGENT_SESSION_DELEGATED_PROMPT_PRESENTATION ||
              block.presentation === AGENT_SESSION_GOAL_CHECK_PRESENTATION))
      ),
    endsWordsReply: message.blocks.some(
      (block) => block.type === 'text' && block.presentation === NATIVE_CHAT_ADVISOR_PRESENTATION
    ),
    failedHook: message.blocks.some(isFailedHookBlock),
    lastCallFailed: lastCallFailed(content.tools),
    interruptsTurn: isInterruptedStatusMessage(message),
    asks: hasNativeChatAskCall(message.blocks),
    optionReplies: asyncAskOptionReplies(message.blocks),
    userText: message.role === 'user' ? message.blocks.find(isTextBlock)?.text : undefined
  }
  const speaks =
    message.role === 'assistant' &&
    facts.rendersProse &&
    content.hasText &&
    !facts.outlivesTurn &&
    !facts.explainsTurn
  return {
    ...facts,
    replyEnd: speaks ? (content.tools.length > 0 ? 'work' : 'words') : undefined,
    ...(mcpApps.length > 0 && { mcpApps })
  }
}

export type NativeChatTurnFold = {
  /** Rows a folded turn must not draw, by index. */
  foldedRows: ReadonlySet<number>
  /** Offer disclosure only for turns that actually hide rows. */
  foldableTurnKeys: ReadonlySet<string>
  /** Failed calls a closed turn keeps below its words, by index. */
  keptFailures: ReadonlySet<number>
}

export const NATIVE_CHAT_EMPTY_TURN_FOLD: NativeChatTurnFold = {
  foldedRows: new Set(),
  foldableTurnKeys: new Set(),
  keptFailures: new Set()
}

/** Narration never answers the turn, but the first after a steer and the last before a question stay visible. */
function keptNarrationRows(rows: readonly NativeChatTurnFoldRow[]): number[] {
  const kept: number[] = []
  const awaitingSteer = new Set<string>()
  const beforeQuestion = new Map<string, number>()
  for (const [index, row] of rows.entries()) {
    const { turnKey } = row
    if (turnKey === undefined) {
      continue
    }
    if (row.steersTurn) {
      awaitingSteer.add(turnKey)
    } else if (row.replyEnd) {
      awaitingSteer.delete(turnKey)
    } else if (row.narrates && row.draws && awaitingSteer.delete(turnKey)) {
      kept.push(index)
    }
    const lead = row.asks ? beforeQuestion.get(turnKey) : undefined
    if (lead !== undefined) {
      kept.push(lead)
    }
    if (row.narrates) {
      beforeQuestion.set(turnKey, index)
    } else if (row.draws && row.role !== 'reasoning') {
      beforeQuestion.delete(turnKey)
    }
  }
  return kept
}

function isAnswerCandidate(row: NativeChatTurnFoldRow): boolean {
  return (
    row.rendersProse && (row.role === 'assistant' || (row.role === 'system' && row.reportsFailure))
  )
}

/** Last assistant prose/system failure per turn, after each steer, before each steer or send-back, leading into each question, and before another reply; no answer means fold all work. */
export function nativeChatTurnAnswerRows(
  rows: readonly NativeChatTurnFoldRow[],
  markerAnswers?: ReadonlyMap<number, number>
): ReadonlySet<number> {
  const answers = new Set(keptNarrationRows(rows))
  const latest = new Map<string, number>()
  /** The agent's last words before the failure that is its turn's latest answer. */
  const wordsBeforeFailure = new Map<string, number>()
  const previousDrawn = new Map<string, number>()
  const lastThought = new Map<string, number>()
  const beforeMarker = new Map<number, number>()
  /** A bot's last real words, which stay when its turn closes on an undrawn marker. */
  const lastBotWords = new Map<string, number>()
  /** Turns whose earlier step left words on screen, so a silent wakeup's progress folds. */
  const answeredBeforeWakeup = new Set<string>()
  const retainReply = (index: number) => {
    answers.add(index)
    const { quietMarker, turnKey } = rows[index]!
    if (!quietMarker || turnKey === undefined) {
      return
    }
    const said =
      reportBeforeMarker(rows, beforeMarker, index) ??
      (answeredBeforeWakeup.has(turnKey) ? undefined : lastBotWords.get(turnKey))
    if (said !== undefined) {
      answers.add(said)
    }
  }
  const retainAnswer = (turnKey: string, index: number) => {
    retainReply(index)
    const said = wordsBeforeFailure.get(turnKey)
    if (said !== undefined) {
      retainReply(said)
      wordsBeforeFailure.delete(turnKey)
    }
  }
  // Later piece -> earlier piece of one reply split by thinking; the pieces show or fold together.
  const splitFrom = new Map<number, number>()
  const awaitingSteerReply = new Set<string>()
  const steerReplies = new Set<number>()
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    if (row.goalCheckAnswer) {
      answers.add(index)
    }
    const markerAnswer = markerAnswers?.get(index)
    if (markerAnswer !== undefined) {
      answers.add(markerAnswer)
    }
    if (row.turnKey === undefined) {
      continue
    }
    const answer = latest.get(row.turnKey)
    const previous = previousDrawn.get(row.turnKey)
    if (
      answer !== undefined &&
      (row.endsAnswer ||
        (row.endsWordsReply && previous === answer && rows[answer]?.replyEnd === 'words'))
    ) {
      retainAnswer(row.turnKey, answer)
      latest.delete(row.turnKey)
    }
    if (row.replyBoundary) {
      if (lastBotWords.delete(row.turnKey)) {
        answeredBeforeWakeup.add(row.turnKey)
      }
    } else if (row.endsAnswer) {
      lastBotWords.delete(row.turnKey)
      answeredBeforeWakeup.delete(row.turnKey)
    }
    if (row.steersTurn) {
      awaitingSteerReply.add(row.turnKey)
    } else if (row.replyEnd && awaitingSteerReply.delete(row.turnKey)) {
      steerReplies.add(index)
      answers.add(index)
    }
    if (row.draws && row.role === 'reasoning') {
      lastThought.set(row.turnKey, index)
    } else if (row.draws && !row.outlivesTurn && !row.backgroundTask) {
      // Durable task/roster cards do not stand as post-reply work, even when an ended command folds.
      if (previous !== undefined && row.quietMarker && latest.has(row.turnKey)) {
        beforeMarker.set(index, previous)
      }
      // Back-to-back replies within a turn all stay visible; a reply that work follows folds.
      if (previous !== undefined && rows[previous]?.replyEnd === 'words' && row.replyEnd) {
        if ((lastThought.get(row.turnKey) ?? -1) > previous) {
          splitFrom.set(index, previous)
          if (steerReplies.has(previous)) {
            steerReplies.add(index)
            answers.add(index)
          }
        } else {
          answers.add(previous)
        }
      }
      previousDrawn.set(row.turnKey, index)
    }
    if (row.botReply && !row.quietMarker) {
      lastBotWords.set(row.turnKey, index)
    }
    if (isAnswerCandidate(row)) {
      const said = latest.get(row.turnKey)
      if (row.role === 'assistant') {
        wordsBeforeFailure.delete(row.turnKey)
      } else if (said !== undefined && rows[said]?.role === 'assistant') {
        wordsBeforeFailure.set(row.turnKey, said)
      }
      latest.set(row.turnKey, index)
    }
    // Words lead into a question from its own row or the row drawn just before it.
    const asker = row.asks ? latest.get(row.turnKey) : undefined
    if (asker !== undefined && (asker === index || asker === previous)) {
      answers.add(asker)
    }
  }
  for (const [turnKey, index] of latest) {
    retainAnswer(turnKey, index)
  }
  for (const answer of answers) {
    const piece = splitFrom.get(answer)
    if (piece !== undefined) {
      answers.add(piece)
    }
  }
  return answers
}

/** Fold settled, unexpanded turns when they gain a duration/status row. Running turns stay open; newly settled turns start collapsed without separate disclosure cleanup. */
export function nativeChatTurnFold({
  rows,
  markerAnswers,
  settledTurnKeys,
  stoppedTurnKeys,
  expandedTurnKeys
}: {
  rows: readonly NativeChatTurnFoldRow[]
  /** The answer each hidden quiet marker follows (`nativeChatQuietAnswers`). */
  markerAnswers?: ReadonlyMap<number, number>
  settledTurnKeys: ReadonlySet<string>
  /** Turns cut by a Stop (`nativeChatStoppedTurnKeys`), whose cut call a provider may report as failed. */
  stoppedTurnKeys?: ReadonlySet<string>
  expandedTurnKeys: ReadonlySet<string>
}): NativeChatTurnFold {
  const answers = nativeChatTurnAnswerRows(withoutCardAnswerSteers(rows), markerAnswers)
  const lastWorkByTurn = new Map<string, number>()
  const spokenTurns = new Set<string>()
  const endingFailures = new Map<string, number>()
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    const { turnKey } = row
    if (turnKey === undefined) {
      continue
    }
    if (row.draws && !row.failedHook) {
      lastWorkByTurn.set(turnKey, index)
    }
    if (row.role === 'assistant' && row.rendersProse) {
      spokenTurns.add(turnKey)
    }
    if (row.lastCallFailed && spokenTurns.has(turnKey)) {
      endingFailures.set(turnKey, index)
    } else if (row.lastCallFailed !== undefined || row.interruptsTurn || isAnswerCandidate(row)) {
      endingFailures.delete(turnKey)
    }
  }
  const foldedRows = new Set<number>()
  const foldableTurnKeys = new Set<string>()
  const keptFailures = new Set<number>()
  const latestReplyAt = new Map<string, number>()
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!
    const { turnKey } = row
    if (turnKey === undefined) {
      continue
    }
    const laterReply = latestReplyAt.get(turnKey) ?? -Infinity
    const answeredFailure = row.commandFailedAt !== undefined && laterReply >= row.commandFailedAt
    if (
      row.role === 'assistant' &&
      row.rendersProse &&
      !row.quietMarker &&
      row.saidAt !== undefined &&
      row.saidAt > laterReply
    ) {
      latestReplyAt.set(turnKey, row.saidAt)
    }
    // User anchors, durable task/roster reports and turn explanations remain outside the fold.
    if (
      row.role === 'user' ||
      !row.draws ||
      (row.outlivesTurn && !answeredFailure) ||
      row.explainsTurn ||
      !settledTurnKeys.has(turnKey)
    ) {
      continue
    }
    // No-prose turns fold wholly behind the status anchor instead of leaving every command expanded.
    if (
      (answers.has(index) && !repeatedAfterBoundary(rows, index, answers)) ||
      (row.failedHook && index > (lastWorkByTurn.get(turnKey) ?? -1))
    ) {
      continue
    }
    if (endingFailures.get(turnKey) === index && !stoppedTurnKeys?.has(turnKey)) {
      if (!expandedTurnKeys.has(turnKey)) {
        keptFailures.add(index)
      }
      continue
    }
    foldableTurnKeys.add(turnKey)
    if (!expandedTurnKeys.has(turnKey)) {
      foldedRows.add(index)
    }
  }
  return { foldedRows, foldableTurnKeys, keptFailures }
}
