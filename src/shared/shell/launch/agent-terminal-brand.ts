import { recognizeAgentProcessFromCommandLine } from '../../agent-status/process/agent-process-recognition'

export const ORCA_TERM_PROGRAM = 'Orca'
export const ORCA_TERM_PROGRAM_ENV = 'ORCA_TERM_PROGRAM'
// Grok's known-terminal capability table matches its xterm.js/VS Code profile, not Orca's name.
export const GROK_TERM_PROGRAM = 'vscode'

type AgentTerminalBrandTarget = {
  launchAgent?: string
  command?: string
}

export function isGrokTerminalLaunch(target: AgentTerminalBrandTarget): boolean {
  return (
    target.launchAgent === 'grok' ||
    recognizeAgentProcessFromCommandLine(target.command ?? '')?.agent === 'grok'
  )
}

/**
 * Why: Grok gates OSC 8 links and mouse-wheel scrollback on a known TERM_PROGRAM (#10613).
 * Advertise the xterm.js-compatible VS Code profile only for Grok; every pane keeps ORCA_TERM_PROGRAM.
 */
export function applyAgentTerminalBrand(
  env: Record<string, string>,
  target: AgentTerminalBrandTarget
): void {
  env[ORCA_TERM_PROGRAM_ENV] = ORCA_TERM_PROGRAM
  if (isGrokTerminalLaunch(target)) {
    env.TERM_PROGRAM = GROK_TERM_PROGRAM
  }
}
