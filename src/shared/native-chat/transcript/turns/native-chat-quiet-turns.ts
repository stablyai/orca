import {
  isExactQuietMarker,
  isQuietBotResult,
  mayEndAsQuietMarker,
  quietBotSaysNothingToReport
} from '../../../bot-quiet-result'
import { isAgentSessionWakeupBoundary } from '../../../agent-session/journal/agent-session-reply-boundary'
import {
  extendTaskTeardown,
  type TaskTeardownSuffix
} from '../../../agent-session/requests/turn-reply-task-teardown'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import { isNativeChatAskCall } from '../../input/questions/native-chat-ask-row'
import { nativeChatRowRunsPullRequestCreate } from '../../tools/native-chat-opened-pull-requests'
import {
  pairNativeChatToolResults,
  type NativeChatToolPairing
} from '../../tools/native-chat-tool-pairing'
import { isTextBlock, type NativeChatMessage } from '../../native-chat-types'
import { isImageOperation } from '../images/native-chat-generated-image'
import {
  deriveNativeChatRowContent,
  nativeChatRowRendersContent
} from '../row-content/native-chat-row-content'
import { nativeChatTextDrawsNothing } from '../row-content/native-chat-first-drawn'
import { NATIVE_CHAT_STREAMING_ID } from '../streaming/native-chat-streaming'
import { fromOtherAgent, opensWithoutAsking } from './native-chat-turn-opened-without-asking'
import type { NativeChatQuietAnswers } from './native-chat-acting-turns'
import type { NativeChatTurnStatus } from './native-chat-turn-status'

/** A row a quiet turn still draws: Orca's cards, another agent's message and the automation run. */
function staysInQuietTurn(message: NativeChatMessage): boolean {
  return (
    (isNativeChatOrcaCard(message) && message.orcaNotice !== 'card-answer') ||
    message.automationRun !== undefined ||
    fromOtherAgent(message)
  )
}

/** Settled cleanly: a failed, interrupted or unconfirmed turn keeps its bar. */
function settledQuietly(status: NativeChatTurnStatus | undefined): boolean {
  return (
    status?.workedSeconds != null && (status.verdict === undefined || status.verdict === 'success')
  )
}

type QuietTurnRow = {
  openedPullRequest: boolean
  hasImages: boolean
  hasTools: boolean
  hasVisibleOutput: boolean
  reply: 'marker' | 'prose' | undefined
}
const quietTurnRows = new WeakMap<NativeChatMessage, QuietTurnRow>()

function readQuietTurnRow(message: NativeChatMessage): QuietTurnRow {
  const cached = quietTurnRows.get(message)
  if (cached) {
    return cached
  }
  const content =
    message.role === 'assistant' ? deriveNativeChatRowContent(message.blocks) : undefined
  const words = content?.markdown ?? ''
  const facts: QuietTurnRow = {
    openedPullRequest: nativeChatRowRunsPullRequestCreate(message),
    hasImages: content?.hasImages ?? false,
    hasTools: (content?.tools.length ?? 0) > 0,
    hasVisibleOutput: message.blocks.some(
      (block) =>
        isNativeChatAskCall(block) ||
        (block.type === 'tool-call' && (block.mcpApp !== undefined || block.state === 'failed')) ||
        (block.type === 'tool-result' && block.isError === true) ||
        block.type === 'background-task' ||
        block.type === 'subagent-group' ||
        (message.role === 'system' &&
          block.type === 'text' &&
          (block.tone === 'error' || block.failure !== undefined))
    ),
    reply: isQuietBotResult(words) ? 'marker' : words.trim() ? 'prose' : undefined
  }
  quietTurnRows.set(message, facts)
  return facts
}

type MarkerPredecessor = 'prose' | 'teardown' | 'work'
const reports = new WeakMap<
  NativeChatMessage,
  { preceding: readonly WeakRef<NativeChatMessage>[]; result: MarkerPredecessor | undefined }
>()

/** Reads the terminal reply across row boundaries, sharing the verdict with the transcript fold. */
export function nativeChatReportBeforeMarker(
  newestFirst: readonly NativeChatMessage[]
): MarkerPredecessor | undefined {
  const newest = newestFirst[0]
  if (!newest) {
    return undefined
  }
  const cached = reports.get(newest)
  if (
    cached &&
    cached.preceding.length < newestFirst.length &&
    (cached.result !== undefined || cached.preceding.length === newestFirst.length - 1) &&
    cached.preceding.every((ref, index) => ref.deref() === newestFirst[index + 1])
  ) {
    return cached.result
  }
  const { result, inspected } = readReportBeforeMarker(newestFirst)
  reports.set(newest, {
    preceding: newestFirst.slice(1, inspected).map((row) => new WeakRef(row)),
    result
  })
  return result
}

function readReportBeforeMarker(
  newestFirst: readonly NativeChatMessage[],
  isMarker = isQuietBotResult
): {
  result?: MarkerPredecessor
  inspected: number
} {
  let teardown: TaskTeardownSuffix | undefined
  for (const [index, row] of newestFirst.entries()) {
    const before = nativeChatBeforeMarker(row, teardown, isMarker)
    if (typeof before === 'string') {
      return { result: before, inspected: index + 1 }
    }
    teardown = before
  }
  return { inspected: newestFirst.length }
}

/** Reads one more row back from a marker: what stands before it, or the teardown calls read so far
 *  (`teardown` for the rows after this one) while nothing decides that. */
export function nativeChatBeforeMarker(
  row: NativeChatMessage,
  teardown: TaskTeardownSuffix | undefined,
  isMarker: (text: string) => boolean
): MarkerPredecessor | TaskTeardownSuffix | undefined {
  let pairing: NativeChatToolPairing | undefined
  // Tool folding appends calls to the assistant row; follow block order backward.
  for (let at = row.blocks.length - 1; at >= 0; at -= 1) {
    const block = row.blocks[at]
    if (block?.type === 'tool-call') {
      const completedResult =
        block.state === undefined && block.endedAs === undefined && block.callId
          ? () => {
              const result = (pairing ??= pairNativeChatToolResults(row.blocks)).resultByCall.get(
                block
              )
              return result?.callId === block.callId && result?.isError !== true
            }
          : undefined
      teardown = extendTaskTeardown(teardown, block, completedResult)
      if (!teardown) {
        return 'work'
      }
    } else if (
      (block?.type === 'text' && block.text.trim() && !isMarker(block.text)) ||
      // Outside a bot's chat a picture answers as words do; one the agent only looked at doesn't.
      (block?.type === 'image-ref' &&
        isMarker !== isQuietBotResult &&
        !row.blocks.some(isImageOperation))
    ) {
      return teardown?.kind === 'lookup' ? 'work' : teardown ? 'teardown' : 'prose'
    }
  }
  return teardown
}

/** Checks each reply-boundary-delimited step newest-first using the shared single-step cache. */
function turnHasReportBeforeMarker(
  newestFirst: readonly NativeChatMessage[],
  isMarker: (text: string) => boolean
): boolean {
  let step: NativeChatMessage[] = []
  const checkStep = (): boolean => {
    if (step.length === 0) {
      return false
    }
    const report =
      isMarker === isQuietBotResult
        ? nativeChatReportBeforeMarker(step)
        : readReportBeforeMarker(step, isMarker).result
    step = []
    return report === 'prose' || report === 'teardown'
  }
  for (const row of newestFirst) {
    if (isAgentSessionWakeupBoundary(row)) {
      if (checkStep()) {
        return true
      }
    } else {
      step.push(row)
    }
  }
  return checkStep()
}

/** Settled turns that ended with only the quiet marker (or, in a bot chat, ran only tools with no
 *  text or visible output) and that no person typed into. Their rows, "Worked for" bar and
 *  "Nothing to report" don't draw; what opened them (mail, an automation run) and the cards Orca
 *  drew during them (item changes, started workers) still do. A turn that ran a PR create command
 *  draws, as does one `keepsTurn` keeps for what else it left, such as a diff. A failed,
 *  interrupted or unconfirmed turn, and one holding someone's message (typed, steered in, or a
 *  connector delivery), draw. */
export function nativeChatQuietTurns(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>,
  keepsTurn: (turnKey: string) => boolean,
  { botChat = false, botAnswers = botChat }: { botChat?: boolean; botAnswers?: boolean } = {}
): { rows: ReadonlySet<number>; turns: ReadonlySet<string> } {
  const isMarker = botAnswers ? isQuietBotResult : isExactQuietMarker
  const excluded = new Set<string>()
  const markerEnds = new Set<string>()
  const usedTools = new Set<string>()
  const notSilentToolOnly = new Set<string>()
  rows.forEach((message, index) => {
    const key = turnKeys[index]
    if (key === undefined) {
      return
    }
    const facts = readQuietTurnRow(message)
    if (
      (message.role === 'user' && !opensWithoutAsking(message)) ||
      facts.openedPullRequest ||
      facts.hasImages
    ) {
      excluded.add(key)
    }
    if (facts.hasTools) {
      usedTools.add(key)
    }
    if (facts.hasVisibleOutput || message.orcaNotice === 'bot-created') {
      notSilentToolOnly.add(key)
    }
    if (facts.reply === 'marker' && isMarker(deriveNativeChatRowContent(message.blocks).markdown)) {
      markerEnds.add(key)
    } else if (facts.reply) {
      markerEnds.delete(key)
      notSilentToolOnly.add(key)
    }
  })
  const candidates = new Set(markerEnds)
  if (botChat) {
    for (const key of usedTools) {
      if (!notSilentToolOnly.has(key)) {
        candidates.add(key)
      }
    }
  }
  const turns = new Set(
    [...candidates].filter(
      (key) => settledQuietly(completedByTurn[key]) && !excluded.has(key) && !keepsTurn(key)
    )
  )
  const byTurn = new Map<string, NativeChatMessage[]>()
  for (let index = rows.length - 1; index >= 0 && turns.size > 0; index -= 1) {
    const key = turnKeys[index]
    const row = rows[index]
    if (
      key === undefined ||
      !turns.has(key) ||
      !markerEnds.has(key) ||
      (row?.role !== 'assistant' && !isAgentSessionWakeupBoundary(row))
    ) {
      continue
    }
    const turnRows = byTurn.get(key)
    if (turnRows) {
      turnRows.push(row)
    } else {
      byTurn.set(key, [row])
    }
  }
  for (const [key, turnRows] of byTurn) {
    if (turnHasReportBeforeMarker(turnRows, isMarker)) {
      turns.delete(key)
    }
  }
  const hidden = new Set<number>()
  rows.forEach((message, index) => {
    const key = turnKeys[index]
    if (key !== undefined && turns.has(key) && !staysInQuietTurn(message)) {
      hidden.add(index)
    }
  })
  return { rows: hidden, turns }
}

function deriveDrawsOnlyQuietMarker(message: NativeChatMessage): boolean {
  // Raw blocks first, so prose rows never build their markdown here.
  if (
    message.role !== 'assistant' ||
    !message.blocks.some((block) => isTextBlock(block) && isQuietBotResult(block.text))
  ) {
    return false
  }
  const content = deriveNativeChatRowContent(message.blocks)
  return (
    !content.hasImages &&
    content.tools.length === 0 &&
    content.subagentGroups.length === 0 &&
    content.backgroundTasks.length === 0 &&
    isQuietBotResult(content.markdown)
  )
}

const markerOnlyRows = new WeakMap<NativeChatMessage, boolean>()

export function drawsOnlyQuietMarker(message: NativeChatMessage): boolean {
  let markerOnly = markerOnlyRows.get(message)
  if (markerOnly === undefined) {
    markerOnly = deriveDrawsOnlyQuietMarker(message)
    markerOnlyRows.set(message, markerOnly)
  }
  return markerOnly
}

const NO_ROWS: ReadonlySet<number> = new Set()

/** Longer than a marker gets in practice, so a longer reply is ruled out unread. */
const MAX_DRESSED_MARKER = 64

/** Whether a reply's whole text may still become the quiet marker. */
export function nativeChatReplyMayEndQuiet(row: NativeChatMessage, botAnswer: boolean): boolean {
  const { role, blocks } = row
  return (
    role === 'assistant' &&
    blocks.every((block) => isTextBlock(block) && block.text.length <= MAX_DRESSED_MARKER) &&
    mayEndAsQuietMarker(deriveNativeChatRowContent(blocks).markdown, botAnswer)
  )
}

/** A transcript holds only whole messages; a journal's reply grows until its agent ends it. */
export function nativeChatReplyMayGrow(row: NativeChatMessage): boolean {
  return row.journalRevision === undefined
    ? row.id === NATIVE_CHAT_STREAMING_ID
    : row.state !== 'completed'
}

/** A reply still growing whose text draws nothing yet. */
export function nativeChatReplyUndrawn(row: NativeChatMessage): boolean {
  return (
    row.role === 'assistant' &&
    nativeChatReplyMayGrow(row) &&
    row.blocks.every(
      (block) =>
        isTextBlock(block) &&
        block.presentation === undefined &&
        nativeChatTextDrawsNothing(block.text)
    )
  )
}

type HeldReplyTurns = {
  working: (index: number) => boolean
  botAnswers: boolean
  /** Also hold a reply until its text draws, where the row it would take stays in view meanwhile. */
  untilDrawn?: boolean
}

/** The newest row that could be a reply still held back, or -1, and whether a thought follows it.
 *  Reads no reply text, so it holds while one streams. */
export function nativeChatHeldReplyCandidate(rows: readonly NativeChatMessage[]): {
  at: number
  thoughtAfter: boolean
} {
  let thoughtAfter = false
  const at = rows.findLastIndex((row) => {
    thoughtAfter ||= row.role === 'reasoning'
    return (
      row.role === 'assistant' ||
      isAgentSessionWakeupBoundary(row) ||
      (row.role !== 'user' &&
        row.role !== 'reasoning' &&
        !isNativeChatOrcaCard(row) &&
        nativeChatRowRendersContent(row.blocks))
    )
  })
  return { at, thoughtAfter }
}

/** The reply being written while it may still become the marker, or -1. Anything of the turn's drawn
 *  after it (another reply, a notice) means it ended or may have, so it draws; so does a thought,
 *  unless the reply already is the whole marker. */
export function nativeChatHeldReply(
  rows: readonly NativeChatMessage[],
  { working, botAnswers, untilDrawn = false }: HeldReplyTurns,
  { at: newest, thoughtAfter } = nativeChatHeldReplyCandidate(rows)
): number {
  if (newest === -1 || !working(newest)) {
    return -1
  }
  if (untilDrawn && nativeChatReplyUndrawn(rows[newest]!)) {
    return newest
  }
  if (!nativeChatReplyMayEndQuiet(rows[newest]!, botAnswers)) {
    return -1
  }
  return thoughtAfter && !drawsOnlyQuietMarker(rows[newest]!) ? -1 : newest
}

/** Replies that take no row, so they leave no gap and never split a tool run: the one still held
 *  back, and marker-only answers, of which a settled one may still read "Nothing to report" (in a
 *  bot's chat, only its turn's last). */
export function nativeChatUndrawnQuietAnswers(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  turns: NativeChatQuietAnswers &
    HeldReplyTurns & {
      automationTurns: ReadonlySet<string>
      /** Other rows that draw nothing, added as the set is built so no caller copies it. */
      toldRows?: readonly number[]
    }
): ReadonlySet<number> {
  const undrawn = undrawnMarkerAnswers(rows, turnKeys, turns)
  const held = nativeChatHeldReply(rows, turns)
  if (held !== -1) {
    undrawn.add(held)
  }
  turns.toldRows?.forEach((index) => undrawn.add(index))
  return undrawn.size === 0 ? NO_ROWS : undrawn
}

function undrawnMarkerAnswers(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  turns: Parameters<typeof nativeChatUndrawnQuietAnswers>[2]
): Set<number> {
  const markerOnly = turns.markerRows.filter((index) => drawsOnlyQuietMarker(rows[index]!))
  const lastByTurn = new Map(markerOnly.map((index) => [turnKeys[index], index]))
  return new Set(
    markerOnly.filter((index) => {
      const turnKey = turnKeys[index]
      const answers =
        !turns.working(index) &&
        !turns.markerAnswers.has(index) &&
        (!turns.botAnswers || lastByTurn.get(turnKey) === index)
      const nothingToReport = quietBotSaysNothingToReport({
        inAutomationTurn: turnKey !== undefined && turns.automationTurns.has(turnKey),
        inActingTurn: turnKey !== undefined && turns.actingTurns.has(turnKey)
      })
      return !(answers && nothingToReport)
    })
  )
}
