import {
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV
} from '../agent-session/lifecycle/launch/agent-session-caller-env'

/** A worker's own credential, not legacy hosts' --dispatch-capability. The name avoids KEY/TOKEN/SECRET, which agents filter out of tool environments. */
export const DISPATCH_CAPABILITY_ENV = 'ORCA_DISPATCH_CAPABILITY'

/** worker-read, transcripts and stop reports mask anything that starts this way (worker-terminal-redaction.ts). */
export const DISPATCH_CAPABILITY_PREFIX = 'dcap_'

/** None where one process runs the commands of many terminals or chats: they all see its first starter's credential. */
export function ownDispatchCapability(env: NodeJS.ProcessEnv): string | undefined {
  const shared =
    // Claude Code's background jobs.
    env.CLAUDE_JOB_DIR ||
    // Codex, when its terminals do not each have a server.
    env.ORCA_CODEX_ISOLATE === '0' ||
    // Agents whose chats share one tool process.
    env[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV] ||
    env[ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV]
  const capability = shared ? undefined : env[DISPATCH_CAPABILITY_ENV]
  // A sandboxed worker can read the runtime's own token; put here and sent from outside, it would be the owner's.
  return capability?.startsWith(DISPATCH_CAPABILITY_PREFIX) ? capability : undefined
}
