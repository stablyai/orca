import type { NativeChatMessage } from '../../native-chat-types'
import { isExactQuietMarker, isQuietBotResult } from '../../../bot-quiet-result'
import { isAgentSessionWakeupBoundary } from '../../../agent-session/journal/agent-session-reply-boundary'
import { deriveNativeChatRowContent } from '../row-content/native-chat-row-content'
import type { TaskTeardownSuffix } from '../../../agent-session/requests/turn-reply-task-teardown'
import { nativeChatBeforeMarker } from './native-chat-quiet-turns'
import { nativeChatBotMessageCardOf } from '../../bot-cards/native-chat-bot-card-kind'

// The orca and gh invocations that post where someone else reads them.
const POSTS =
  /(?:\borca(?:-dev|-ide)?\}?"?\s+(?:slack\s+(?:post|attach)|bot\s+reply|linear\s+(?:comment|create|save-issue))|\bgh\s+(?:pr|issue)\s+(?:comment|review|create))\b/

function toolCommand(input: unknown): string {
  const command =
    typeof input === 'object' && input !== null && 'command' in input ? input.command : input
  return Array.isArray(command) ? command.join(' ') : typeof command === 'string' ? command : ''
}

/** Words or an image, wherever the marker sits around them. */
function rowSays(message: NativeChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.blocks.some(
      (block) =>
        block.type === 'image-ref' ||
        (block.type === 'text' && block.text.trim() && !isQuietBotResult(block.text))
    )
  )
}

function rowActs(message: NativeChatMessage): boolean {
  return (
    (message.role === 'assistant' && message.blocks.some((block) => block.type === 'image-ref')) ||
    message.botItemNote?.by === 'bot' ||
    message.agentStart === true ||
    message.automationSaved !== undefined ||
    nativeChatBotMessageCardOf(message) !== null ||
    message.blocks.some(
      (block) =>
        block.type === 'tool-call' &&
        block.state !== 'failed' &&
        POSTS.test(toolCommand(block.input))
    )
  )
}

export type NativeChatQuietAnswers = {
  /** The replies that hold the quiet marker, by row index. */
  markerRows: readonly number[]
  /** The quiet turns where the agent said or showed something, or did something others see: changed
   *  a file or an item, started a worker, saved an automation or posted to a source. Its quiet
   *  result there is not "nothing to report". */
  actingTurns: ReadonlySet<string>
  /** Outside a bot's chat, each marker an answer to the same message hides, and that answer's row,
   *  which a closed turn keeps in view. */
  markerAnswers: ReadonlyMap<number, number>
  botAnswers: boolean
}

export function nativeChatQuietAnswers(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  {
    changedFiles,
    botAnswers = false
  }: {
    /** Whether the row's turn draws its changed files; one yes among its rows will do. */
    changedFiles?: (turnKey: string, message: NativeChatMessage) => boolean
    botAnswers?: boolean
  }
): NativeChatQuietAnswers {
  const isMarker = botAnswers ? isQuietBotResult : isExactQuietMarker
  const markerRows = rows.flatMap((message, index) =>
    message.role === 'assistant' &&
    message.blocks.some((block) => block.type === 'text' && isMarker(block.text)) &&
    (botAnswers || isMarker(deriveNativeChatRowContent(message.blocks).markdown))
      ? [index]
      : []
  )
  const markerTurns = new Set(markerRows.flatMap((index) => turnKeys[index] ?? []))
  const actingTurns = new Set<string>()
  const markerAnswers = new Map<number, number>()
  /** Per turn, back to the person's message: the markers still looking for the answer before them,
   *  what stands between, and the newest answer found. */
  const steps = new Map<
    string,
    { waiting: number[]; between: TaskTeardownSuffix | 'work' | undefined; answer?: number }
  >()
  const endStep = (key: string): void => {
    const { waiting = [], answer } = steps.get(key) ?? {}
    if (answer !== undefined) {
      waiting.forEach((marker) => markerAnswers.set(marker, answer))
    }
    steps.delete(key)
  }
  const markers = new Set(markerRows)
  for (let index = rows.length - 1; index >= 0 && markerTurns.size > 0; index -= 1) {
    const message = rows[index]!
    const key = turnKeys[index]
    if (key === undefined || !markerTurns.has(key)) {
      continue
    }
    if (changedFiles?.(key, message) || rowActs(message) || (botAnswers && rowSays(message))) {
      actingTurns.add(key)
    }
    if (botAnswers) {
      continue
    }
    if (message.role === 'user' && message.from === undefined) {
      endStep(key)
      continue
    }
    let step = steps.get(key)
    if (step && isAgentSessionWakeupBoundary(message)) {
      step.between = undefined
    }
    if (message.role !== 'assistant') {
      continue
    }
    if (markers.has(index)) {
      if (!step) {
        step = { waiting: [], between: undefined }
        steps.set(key, step)
      }
      step.waiting.push(index)
      step.between = undefined
    }
    // Words that work followed fold away with it.
    if (!step?.waiting.length || step.between === 'work') {
      continue
    }
    const before = nativeChatBeforeMarker(message, step.between, isMarker)
    if (before === 'prose' || before === 'teardown') {
      step.waiting.forEach((marker) => markerAnswers.set(marker, index))
      step.waiting = []
      step.answer ??= index
    } else {
      step.between = before
    }
  }
  Array.from(steps.keys()).forEach(endStep)
  return { markerRows, actingTurns, markerAnswers, botAnswers }
}
