import { getPowerShellClaudeShellFunction } from './claude-shell-function'
import {
  CODEX_SHELL_FUNCTION_HELPER_NAME,
  getPowerShellCodexShellLaunchPreflight
} from './codex-shell-function'
import { getPowerShellEscapeNativeArgsFunction } from '../powershell-native-argument'

/** The functions `getPowerShellAgentWrappers` defines. */
export const POWERSHELL_AGENT_WRAPPER_NAMES = [
  'claude',
  'codex',
  CODEX_SHELL_FUNCTION_HELPER_NAME
] as const

/** Orca's PowerShell `codex` and `claude` wrappers, after the argument escaping both call. */
export function getPowerShellAgentWrappers(): string {
  return [
    getPowerShellEscapeNativeArgsFunction(),
    getPowerShellCodexShellLaunchPreflight(),
    getPowerShellClaudeShellFunction()
  ].join('\n')
}
