import { agentSessionFailureFact } from '../../agent-session/failures/agent-session-failure'
import type { AgentSessionFailureSay } from '../../agent-session/failures/agent-session-failure-copy'
import { agentSessionFailureSentence } from '../../agent-session/failures/agent-session-failure-words'

export function automationRunAgentAuthErrorText(
  params: Record<string, string | number> | null | undefined,
  say?: AgentSessionFailureSay
): string | null {
  const agent = typeof params?.agent === 'string' && params.agent ? params.agent : null
  const account = params?.account
  if (!agent || (account !== undefined && account !== 'managed' && account !== 'system')) {
    return null
  }
  const fact = agentSessionFailureFact('notSignedIn', account ? { account } : {})
  return agentSessionFailureSentence(fact, 'row', { agentName: agent }, say)
}
