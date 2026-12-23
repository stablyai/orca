import {
  isAgentSessionConversationCommand,
  type AgentSessionConversationCommand,
  type AgentSessionConversationCommandResult
} from '../../../agent-session/conversation-context/agent-session-conversation-command'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../agent-session/failures/agent-session-failure'
import {
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureSay
} from '../../../agent-session/failures/agent-session-failure-copy'
import { agentSessionFailureSentence } from '../../../agent-session/failures/agent-session-failure-words'
import { agentSessionFailureStatedByRow } from '../../../agent-session/failures/agent-session-visible-failures'
import type { AgentSessionWriteNoticeSentence } from '../../../agent-session/failures/agent-session-write-notice-copy'
import { structuredAgentSessionCommandHostRefusalCause } from '../../../agent-session/failures/structured-agent-session-command-refusal-cause'
import type { StructuredAgentSessionCommandRefusalCause } from '../../../agent-session/view/structured-agent-session-composer'

/** Ahead leaves command text untouched behind an unanswered local send; other holds return an explicit refusal. */
export type StructuredConversationCommandHold =
  | 'ahead'
  | 'working'
  | 'prompt'
  | 'background'
  | 'sending'

/** Queued commands wait only for earlier unaccepted sends; ordinary commands wait for all in-flight agent work. */
export function structuredConversationCommandHold(input: {
  command: AgentSessionConversationCommand
  /** A /compact the host can hold as a card behind the turn or prompt. */
  waitsInLine: boolean
  /** A turn runs, or the chat shows the agent working on a message it has not answered. */
  agentWorking: boolean
  promptPending: boolean
  /** Holds /clear and /new; the host knows whether the agent can compact beside them. */
  backgroundTasksRunning: boolean
  /** A rewind on its way holds any command, in background work's words. */
  rewindInFlight?: boolean
  sendPending: boolean
}): StructuredConversationCommandHold | null {
  if (input.rewindInFlight || (input.backgroundTasksRunning && input.command !== 'compact')) {
    return 'background'
  }
  if (input.waitsInLine) {
    return input.sendPending ? 'ahead' : null
  }
  if (input.promptPending) {
    return 'prompt'
  }
  if (input.agentWorking) {
    return 'working'
  }
  if (input.sendPending) {
    return 'sending'
  }
  return null
}

/** The sentences a held command shows. */
export function heldConversationCommandParts(
  command: AgentSessionConversationCommand,
  hold: Exclude<StructuredConversationCommandHold, 'ahead'>
): AgentSessionWriteNoticeSentence[] {
  if (command === 'new') {
    return [hold === 'prompt' ? 'answerFirst' : hold === 'working' ? 'waitForTurn' : 'pendingWork']
  }
  const clear = command === 'clear'
  switch (hold) {
    case 'prompt':
      return [clear ? 'clearAfterAnswer' : 'compactAfterAnswer']
    case 'working':
      return ['agentStillWorking', clear ? 'runClearWhenDone' : 'runCompactWhenDone']
    case 'sending':
      return [clear ? 'clearAfterSending' : 'compactAfterSending']
    case 'background':
      return ['pendingWork']
  }
}

/** Translate complete known facts/commands; preserve host text for older/newer payloads this client cannot interpret. */
function conversationCommandFailureText(
  result: AgentSessionConversationCommandResult,
  agentName: string | undefined,
  say: AgentSessionFailureSay
): string | null {
  const fact = isAgentSessionConversationCommand(result.command)
    ? readWholeAgentSessionFailureFact(result.failure)
    : undefined
  if (!fact) {
    return result.error ?? null
  }
  return agentSessionFailureSentence(fact, 'row', { agentName, command: result.command }, say)
}

/** What a command's reply shows: nothing for a start failure a row already states; otherwise its failure in words that name the agent, and the cause a host refusal names. */
export function conversationCommandReply(
  value: AgentSessionConversationCommandResult,
  input: {
    agentName?: string
    /** What the chat's loaded start-failure rows state when the reply lands. */
    startFailures: readonly AgentSessionFailureFact[]
    say?: AgentSessionFailureSay
  }
): { accepted: boolean; error: string | null; cause?: StructuredAgentSessionCommandRefusalCause } {
  // Clear/new-command failures may belong elsewhere and need host wording.
  if (
    isAgentSessionConversationCommand(value.command) &&
    value.command === 'compact' &&
    agentSessionFailureStatedByRow(value.failure, input.startFailures)
  ) {
    return { accepted: false, error: null }
  }
  const error = conversationCommandFailureText(
    value,
    input.agentName,
    input.say ?? sayAgentSessionFailureEnglish
  )
  if (value.state === 'completed' && (!error || value.command === 'new')) {
    return { accepted: true, error }
  }
  const cause = structuredAgentSessionCommandHostRefusalCause(value)
  return { accepted: false, error, ...(cause ? { cause } : {}) }
}
