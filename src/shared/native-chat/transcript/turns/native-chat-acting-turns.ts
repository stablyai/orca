import type { NativeChatMessage } from '../../native-chat-types'
import { isExactQuietMarker, isQuietBotResult } from '../../../bot-quiet-result'
import { isAgentSessionReplyBoundary } from '../../../agent-session/journal/agent-session-reply-boundary'
import { deriveNativeChatRowContent } from '../row-content/native-chat-row-content'
import { nativeChatTurnReportBeforeMarker } from './native-chat-quiet-turns'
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
  /** Outside a bot's chat, the markers under an answer to the same message that stays in view. */
  answeredRows: ReadonlySet<number>
  /** Those answers, which a closed turn keeps in view. */
  keptRows: ReadonlySet<number>
  botAnswers: boolean
}

export function nativeChatQuietAnswers(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  {
    changedTurns,
    botAnswers = false
  }: {
    /** The turns that draw their changed files. */
    changedTurns?: Pick<ReadonlyMap<string, unknown>, 'has'>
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
  const answeredRows = new Set<number>()
  const keptRows = new Set<number>()
  /** Per turn, the rows from a marker back to the person's message before it. */
  const steps = new Map<
    string,
    { markers: number[]; indices: number[]; newestFirst: NativeChatMessage[] }
  >()
  const endStep = (key: string): void => {
    const step = steps.get(key)
    // Words that work followed fold away with it.
    const report = step && nativeChatTurnReportBeforeMarker(step.newestFirst, isMarker)
    if (step && report) {
      keptRows.add(step.indices[step.newestFirst.indexOf(report)]!)
      step.markers.forEach((index) => answeredRows.add(index))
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
    if (changedTurns?.has(key) || rowActs(message) || (botAnswers && rowSays(message))) {
      actingTurns.add(key)
    }
    if (botAnswers) {
      continue
    }
    if (message.role === 'user' && message.from === undefined) {
      endStep(key)
    } else if (markers.has(index) && !steps.has(key)) {
      steps.set(key, { markers: [index], indices: [index], newestFirst: [message] })
    } else if (message.role === 'assistant' || isAgentSessionReplyBoundary(message)) {
      const step = steps.get(key)
      step?.newestFirst.push(message)
      step?.indices.push(index)
      if (markers.has(index)) {
        step?.markers.push(index)
      }
    }
  }
  Array.from(steps.keys()).forEach(endStep)
  return { markerRows, actingTurns, answeredRows, keptRows, botAnswers }
}
