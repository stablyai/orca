// A new bot's setup after it exists, as its first screen lists it: its agent starting, then its first
// message. Read from the kickoff turn's own journal rows, so a network retry or a failure shows with
// the agent's words instead of a step that looks done while nothing happens.
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import type { AgentJournalSubmission } from '../agent-session/journal/agent-session-journal-types'
import { agentSessionFailureDetailText } from '../agent-session/failures/agent-session-failure-quoted-detail'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact,
  type UnreadAgentSessionFailureFact
} from '../agent-session/failures/agent-session-failure'

export type BotSetupRefusal = {
  reason: string
  rejection?: UnreadAgentSessionFailureFact
  /** The refused send, so a fix applied to this refusal is never taken for a later one's. */
  submissionId?: string
}

type KickoffSubmission = Pick<AgentJournalSubmission, 'dispatchState' | 'reason' | 'rejection'> &
  Partial<Pick<AgentJournalSubmission, 'clientMessageId'>>

export function botSetupRefusal(session: {
  isWorking: boolean
  submissions?: readonly KickoffSubmission[]
}): BotSetupRefusal | null {
  const latest = session.isWorking ? undefined : session.submissions?.at(-1)
  return latest?.dispatchState === 'rejected'
    ? {
        reason: latest.reason ?? '',
        ...(latest.rejection ? { rejection: latest.rejection } : {}),
        ...(latest.clientMessageId ? { submissionId: latest.clientMessageId } : {})
      }
    : null
}

export type BotSetupStepState = 'pending' | 'running' | 'done' | 'failed'

/** `detail`: the latest status line about the step (a retry, a failure), as the agent reported it.
 *  `diagnostic`: what the agent printed behind that line (its stderr tail and exit status), for Details.
 *  `failureKind`: the typed failure behind that line, so the card can offer the same fix as its row. */
export type BotSetupStep = {
  state: BotSetupStepState
  detail?: string
  diagnostic?: string
  failureKind?: string
  failure?: AgentSessionFailureFact
  /** The row or refused send that reported `failure`, which a fix applied to it is keyed by. */
  failureId?: string
}

export type BotSetupSteps = { start: BotSetupStep; reply: BotSetupStep }

const PROBLEM_TONES: ReadonlySet<string> = new Set(['warning', 'error', 'failed', 'failure'])

type Problem = {
  text: string
  diagnostic?: string
  failureKind?: string
  failure?: AgentSessionFailureFact
  failureId?: string
}

function problemOf(message: NativeChatMessage): Problem | null {
  if (message.role !== 'system') {
    return null
  }
  for (const block of message.blocks) {
    if (
      block.type === 'text' &&
      block.text.trim() !== '' &&
      (block.failure !== undefined || (block.tone !== undefined && PROBLEM_TONES.has(block.tone)))
    ) {
      const text = block.text.trim()
      // The chat row keeps the same words behind its Details; the setup card shows them too.
      const diagnostic = agentSessionFailureDetailText(block.failure)?.trim()
      const failure = readWholeAgentSessionFailureFact(block.failure)
      return {
        text,
        ...(diagnostic && diagnostic !== text ? { diagnostic } : {}),
        ...(block.failure ? { failureKind: block.failure.kind } : {}),
        ...(failure ? { failure, failureId: message.id } : {})
      }
    }
  }
  return null
}

/** `turn`: the kickoff turn's rows so far. `ended`: it ended without the bot's words. `agentReady`:
 *  the host says the agent is up. `refused`: why the kickoff was refused before any turn opened. */
export function botSetupSteps(input: {
  turn: readonly NativeChatMessage[]
  ended: boolean
  agentReady: boolean
  refused: BotSetupRefusal | null
}): BotSetupSteps {
  const { turn, ended, agentReady, refused } = input
  if (refused !== null) {
    const failure = readWholeAgentSessionFailureFact(refused.rejection)
    const diagnostic = agentSessionFailureDetailText(failure)?.trim()
    return {
      start: {
        state: 'failed',
        ...(refused.reason.trim() ? { detail: refused.reason.trim() } : {}),
        ...(failure ? { failureKind: failure.kind, failure } : {}),
        ...(failure && refused.submissionId ? { failureId: refused.submissionId } : {}),
        ...(diagnostic ? { diagnostic } : {})
      },
      reply: { state: 'pending' }
    }
  }
  // It answered (words or a tool call), so it is up even if the host's phase lags.
  const started = agentReady || turn.some((message) => message.role === 'assistant')
  // Ended, the last problem line says why; running, a retry line is current only while nothing came after it.
  const last = turn.at(-1)
  const problem = ended
    ? turn.flatMap((message) => problemOf(message) ?? []).at(-1)
    : last && problemOf(last)
  const step = (state: BotSetupStepState): BotSetupStep =>
    problem
      ? {
          state,
          detail: problem.text,
          ...(problem.diagnostic ? { diagnostic: problem.diagnostic } : {}),
          ...(problem.failureKind ? { failureKind: problem.failureKind } : {}),
          ...(problem.failure ? { failure: problem.failure } : {}),
          ...(problem.failureId ? { failureId: problem.failureId } : {})
        }
      : { state }
  const now = step(ended ? 'failed' : 'running')
  return started
    ? { start: { state: 'done' }, reply: now }
    : { start: now, reply: { state: 'pending' } }
}
