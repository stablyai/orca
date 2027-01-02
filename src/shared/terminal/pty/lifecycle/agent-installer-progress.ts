import { recognizeAgentProcess } from '../../../agent-status/process/agent-process-recognition'

/** `agentInFront`: some installers end by starting the agent, or run a program of its name on the
 *  way; only the host's own look for the agent tells which. */
export type AgentInstallerProgress = 'running' | 'agentInFront' | 'ended'

type SeenTerminal = {
  foregroundProcess?: string | null
  idleShellProven?: boolean
  runningWork?: string
  childProcessEvidence?: string
}

/** What an agent's installer shows in its terminal; an unreadable one counts as running. */
export function agentInstallerProgress(
  seen: SeenTerminal | null | undefined,
  agent: string
): AgentInstallerProgress {
  if (
    seen?.idleShellProven ||
    seen?.runningWork === 'idle' ||
    seen?.childProcessEvidence === 'no-children'
  ) {
    return 'ended'
  }
  return recognizeAgentProcess(seen?.foregroundProcess)?.agent === agent
    ? 'agentInFront'
    : 'running'
}
