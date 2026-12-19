/** Share marker timing across daemon/relay/local transports to prevent double startup delivery and unnecessary waits. */

export const SHELL_READY_TIMEOUT_MS = 15_000
export const POWERSHELL_STARTUP_INPUT_PENDING = 'orca-input-pending'
export const POWERSHELL_STARTUP_INPUT_END = 'orca-input-end'

/** zsh precmd, bash PROMPT_COMMAND and pwsh prompt emit when input is ready; other wrapped shells emit during startup before the reader. */
export function shellReadyMarkerComesFromLineEditor(shellPath: string): boolean {
  const shellName = shellPath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
  return shellName === 'bash' || shellName === 'zsh' || shellName === 'pwsh'
}
