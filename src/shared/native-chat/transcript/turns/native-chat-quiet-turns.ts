import { isQuietBotResult, quietBotSaysNothingToReport } from '../../../bot-quiet-result'
import {
  extendTaskTeardown,
  type TaskTeardownSuffix
} from '../../../agent-session/requests/turn-reply-task-teardown'
import { isNativeChatOrcaCard } from '../../native-chat-orca-card'
import { nativeChatRowRunsPullRequestCreate } from '../../tools/native-chat-opened-pull-requests'
import { isTextBlock, type NativeChatMessage } from '../../native-chat-types'
import { deriveNativeChatRowContent } from '../row-content/native-chat-row-content'
import type { NativeChatTurnStatus } from './native-chat-turn-status'

function fromOtherAgent(message: NativeChatMessage): boolean {
  return message.role === 'user' && message.from !== undefined
}

/** A row that opened the turn for the agent rather than a person typing to it: a hidden card answer,
 *  Orca's own notice, another agent's message (item, worker or chat mail) or an automation's run. */
function opensWithoutAsking(message: NativeChatMessage): boolean {
  return (
    message.orcaNotice === 'card-answer' ||
    message.orcaNotice === 'bot-created' ||
    message.automationRun !== undefined ||
    fromOtherAgent(message)
  )
}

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

/** Settled turns that ended with only the quiet marker and that no person typed into. Their rows,
 *  "Worked for" bar and "Nothing to report" don't draw; what opened them (mail, an automation run)
 *  and the cards Orca drew during them (item changes, started workers) still do. A turn that ran a
 *  PR create command draws, as does one `keepsTurn` keeps for what else it left, such as a diff. A
 *  failed, interrupted or unconfirmed turn, and one holding someone's message (typed, steered in, or a connector
 *  delivery), draw. */
export function nativeChatQuietTurns(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>,
  keepsTurn: (turnKey: string) => boolean
): { rows: ReadonlySet<number>; turns: ReadonlySet<string> } {
  const asked = new Set<string>()
  const openedPullRequest = new Set<string>()
  const markerEnds = new Set<string>()
  const showedImage = new Set<string>()
  rows.forEach((message, index) => {
    const key = turnKeys[index]
    if (key === undefined) {
      return
    }
    if (message.role === 'user' && !opensWithoutAsking(message)) {
      asked.add(key)
    }
    if (nativeChatRowRunsPullRequestCreate(message)) {
      openedPullRequest.add(key)
    }
    if (message.role === 'assistant') {
      const content = deriveNativeChatRowContent(message.blocks)
      if (content.hasImages) {
        showedImage.add(key)
      }
      const words = content.markdown
      if (isQuietBotResult(words)) {
        markerEnds.add(key)
      } else if (words.trim()) {
        markerEnds.delete(key)
      }
    }
  })
  const turns = new Set(
    [...markerEnds].filter(
      (key) =>
        settledQuietly(completedByTurn[key]) &&
        !asked.has(key) &&
        !openedPullRequest.has(key) &&
        !showedImage.has(key) &&
        !keepsTurn(key)
    )
  )
  // Tool folding appends calls to the assistant row. Follow the block order through cleanup.
  const blocked = new Set<string>()
  const teardown = new Map<string, TaskTeardownSuffix>()
  for (let index = rows.length - 1; index >= 0 && turns.size > blocked.size; index -= 1) {
    const key = turnKeys[index]
    const row = rows[index]
    if (key === undefined || !turns.has(key) || blocked.has(key) || row?.role !== 'assistant') {
      continue
    }
    for (let at = row.blocks.length - 1; at >= 0; at -= 1) {
      const block = row.blocks[at]
      if (block?.type === 'tool-call') {
        const suffix = extendTaskTeardown(teardown.get(key), block)
        if (!suffix) {
          blocked.add(key)
          break
        }
        teardown.set(key, suffix)
      } else if (block?.type === 'text' && block.text.trim() && !isQuietBotResult(block.text)) {
        if (teardown.get(key)?.kind === 'lookup') {
          blocked.add(key)
        } else {
          turns.delete(key)
        }
        break
      }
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

function drawsOnlyQuietMarker(message: NativeChatMessage): boolean {
  let markerOnly = markerOnlyRows.get(message)
  if (markerOnly === undefined) {
    markerOnly = deriveDrawsOnlyQuietMarker(message)
    markerOnlyRows.set(message, markerOnly)
  }
  return markerOnly
}

const NO_ROWS: ReadonlySet<number> = new Set()

/** Marker-only bot answers take no row, so they never split a tool run; a settled turn's last may
 *  still read "Nothing to report". */
export function nativeChatUndrawnQuietAnswers(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  turns: {
    automationTurns: ReadonlySet<string>
    actingTurns: ReadonlySet<string>
    working: (index: number) => boolean
  }
): ReadonlySet<number> {
  const markerOnly = rows.flatMap((message, index) =>
    drawsOnlyQuietMarker(message) ? [index] : []
  )
  if (markerOnly.length === 0) {
    return NO_ROWS
  }
  const lastByTurn = new Map(markerOnly.map((index) => [turnKeys[index], index]))
  return new Set(
    markerOnly.filter((index) => {
      const turnKey = turnKeys[index]
      const endsSettledTurn = !turns.working(index) && lastByTurn.get(turnKey) === index
      const nothingToReport = quietBotSaysNothingToReport({
        inAutomationTurn: turnKey !== undefined && turns.automationTurns.has(turnKey),
        inActingTurn: turnKey !== undefined && turns.actingTurns.has(turnKey)
      })
      return !(endsSettledTurn && nothingToReport)
    })
  )
}
