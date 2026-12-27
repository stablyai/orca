import type { NativeChatMessage } from '../../native-chat-types'
import { isQuietBotResult } from '../../../bot-quiet-result'
import { isAgentSessionReplyBoundary } from '../../../agent-session/journal/agent-session-reply-boundary'
import { nativeChatTurnHasReportBeforeMarker } from './native-chat-quiet-turns'
import { nativeChatBotMessageCardOf } from '../../bot-cards/native-chat-bot-card-kind'

// The orca and gh invocations that post where someone else reads them.
const POSTS =
  /(?:\borca(?:-dev|-ide)?\}?"?\s+(?:slack\s+(?:post|attach)|bot\s+reply|linear\s+(?:comment|create|save-issue))|\bgh\s+(?:pr|issue)\s+(?:comment|review|create))\b/

function toolCommand(input: unknown): string {
  const command =
    typeof input === 'object' && input !== null && 'command' in input ? input.command : input
  return Array.isArray(command) ? command.join(' ') : typeof command === 'string' ? command : ''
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
  /** The quiet turns where the agent said something that stays in view or showed an image, or did
   *  something others see: changed a file or an item, started a worker, saved an automation or
   *  posted to a source. Its quiet result there is not "nothing to report". */
  actingTurns: ReadonlySet<string>
}

const NO_QUIET_ANSWERS: NativeChatQuietAnswers = { markerRows: [], actingTurns: new Set() }

export function nativeChatQuietAnswers(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  /** The turns that draw their changed files. */
  changedTurns?: Pick<ReadonlyMap<string, unknown>, 'has'>
): NativeChatQuietAnswers {
  const markerRows = rows.flatMap((message, index) =>
    message.role === 'assistant' &&
    message.blocks.some((block) => block.type === 'text' && isQuietBotResult(block.text))
      ? [index]
      : []
  )
  if (markerRows.length === 0) {
    return NO_QUIET_ANSWERS
  }
  const quiet = new Set(markerRows.map((index) => turnKeys[index]))
  const actingTurns = new Set<string>()
  const newestFirst = new Map<string, NativeChatMessage[]>()
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const message = rows[index]!
    const key = turnKeys[index]
    if (key === undefined || !quiet.has(key) || actingTurns.has(key)) {
      continue
    }
    if (changedTurns?.has(key) || rowActs(message)) {
      actingTurns.add(key)
    } else if (message.role === 'assistant' || isAgentSessionReplyBoundary(message)) {
      const turnRows = newestFirst.get(key)
      if (turnRows) {
        turnRows.push(message)
      } else {
        newestFirst.set(key, [message])
      }
    }
  }
  for (const [key, turnRows] of newestFirst) {
    // Words that work followed fold away with it.
    if (!actingTurns.has(key) && nativeChatTurnHasReportBeforeMarker(turnRows)) {
      actingTurns.add(key)
    }
  }
  return { markerRows, actingTurns }
}
