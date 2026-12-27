import {
  ALL_TUI_AGENTS,
  TUI_AGENT_DISPLAY_NAMES
} from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

/** Fixed host fallback; the renderer replaces it with localized copy when it can. */
export const STARTUP_PROMPT_RECOVERY_WARNING =
  '{{agent}} started but Orca could not confirm prompt submission. Check the terminal for pasted text before retrying.'

export function startupPromptRecoveryAgentName(agent: TuiAgent): string {
  return TUI_AGENT_DISPLAY_NAMES[agent] ?? 'The agent'
}

export function formatStartupPromptRecoveryWarning(agent: TuiAgent): string {
  return STARTUP_PROMPT_RECOVERY_WARNING.replace('{{agent}}', startupPromptRecoveryAgentName(agent))
}

/** Splits the host's fixed fallback suffix so only the recovery sentence is localized. */
export function stripStartupPromptRecoveryWarning(
  warning: string
): { agent: TuiAgent; precedingWarning: string } | null {
  for (const agent of ALL_TUI_AGENTS) {
    const fallback = formatStartupPromptRecoveryWarning(agent)
    if (warning === fallback) {
      return { agent, precedingWarning: '' }
    }
    const suffix = ` ${fallback}`
    if (warning.endsWith(suffix)) {
      return { agent, precedingWarning: warning.slice(0, -suffix.length) }
    }
  }
  return null
}
