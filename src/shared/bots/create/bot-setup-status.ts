// A new bot's setup after it exists, as its first screen says it in one line. Read from the kickoff
// turn's own journal rows, so a network retry or a failure shows with the agent's words.
import type { NativeChatMessage, NativeChatTextBlock } from '../../native-chat/native-chat-types'
import { agentSessionFailureDetails } from '../../agent-session/failures/agent-session-start-problem-words'
import type { AgentSessionFailureFact } from '../../agent-session/failures/agent-session-failure'
import type { AgentSessionAccountKind } from '../../agent-session/failures/agent-session-availability'
import type { BotChatTranslate } from '../chat-tree/bot-chat-tree'

/** Why the host refused the kickoff before any turn opened, with the agent's own words when it has
 *  them; `notSignedIn` names the account a refusal for a missing sign-in is about. */
export type BotSetupRefusal = {
  reason: string
  providerDetail?: string
  /** The refusal's failure kind, which picks the action that fixes it. */
  kind?: string
  failure?: AgentSessionFailureFact
  notSignedIn?: { account?: AgentSessionAccountKind }
}

type Problem = { detail?: string; providerDetail?: string; notice?: NativeChatTextBlock }

/** `detail`: the latest status line (a retry, a failure), as the agent reported it.
 *  `providerDetail`: the agent's own words behind a failure, such as why its CLI exited.
 *  `notice`: the line both came from. */
export type BotSetupStatus = Problem & { state: 'starting' | 'importing' | 'failed' }

const PROBLEM_TONES: ReadonlySet<string> = new Set(['warning', 'error', 'failed', 'failure'])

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
      const words = [agentSessionFailureDetails(block.failure), block.providerFrame?.payload.head]
      return {
        ...withProviderDetail(block.text, words.filter(Boolean).join('\n\n')),
        notice: block
      }
    }
  }
  return null
}

function withProviderDetail(text: string, providerDetail: string | undefined): Problem {
  const detail = text.trim()
  const words = providerDetail?.trim()
  return {
    ...(detail ? { detail } : {}),
    ...(words && words !== detail ? { providerDetail: words } : {})
  }
}

/** `turn`: the kickoff turn's rows so far. `ended`: it ended without the bot's words.
 *  `agentReady`: the host says the agent is up. `imported`: it takes over another app's bot, whose
 *  files it reads before it speaks. `refused`: why the kickoff was refused before any turn opened. */
export function botSetupStatus(input: {
  turn: readonly NativeChatMessage[]
  ended: boolean
  agentReady: boolean
  imported: boolean
  refused: BotSetupRefusal | null
}): BotSetupStatus {
  const { turn, ended, agentReady, imported, refused } = input
  if (refused !== null) {
    return { state: 'failed', ...withProviderDetail(refused.reason, refused.providerDetail) }
  }
  // Ended, the last problem line says why; running, a retry line is current only while nothing came after it.
  const last = turn.at(-1)
  const problem = ended
    ? turn.flatMap((message) => problemOf(message) ?? []).at(-1)
    : last && problemOf(last)
  // It answered (words or a tool call), so it is up even if the host's phase lags.
  const started = agentReady || turn.some((message) => message.role === 'assistant')
  return {
    state: ended ? 'failed' : imported && started ? 'importing' : 'starting',
    ...problem
  }
}

/** The one line under a new bot's name, until its first words. */
export function botSetupLine(status: BotSetupStatus, agent: string, t: BotChatTranslate): string {
  if (status.state === 'failed') {
    return t('bots.firstScreen.failed', 'Couldn’t finish setting up')
  }
  if (status.detail) {
    return status.detail
  }
  return status.state === 'importing'
    ? t('bots.firstScreen.importing', 'Preparing the import…')
    : t('bots.firstScreen.starting', 'Starting {{agent}}…', { agent })
}
