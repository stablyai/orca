import { getAgentResumeArgv } from '../../agent-launch/startup/agent-resume-argv'
import type {
  AgentProviderSessionKey,
  ResumableTuiAgent
} from '../../agent-session/lifecycle/agent-session-resume'

const SESSION_KEYS: readonly AgentProviderSessionKey[] = ['session_id', 'conversation_id']
const PROBE_SESSION_ID = '00000000-0000-4000-8000-000000000000'

/** The key an agent resumes a session id by; null for agents that resume from a transcript file. */
export function pluginResumeKey(agent: ResumableTuiAgent): AgentProviderSessionKey | null {
  return (
    SESSION_KEYS.find((key) => getAgentResumeArgv(agent, { key, id: PROBE_SESSION_ID }) !== null) ??
    null
  )
}
