import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import {
  AUTO_COMPACT_WINDOW_OPTION_ID,
  DEFAULT_AUTO_COMPACT_WINDOW,
  normalizeAutoCompactWindow
} from '../auto-compact-window'
import { removeAgentArgOption } from './agent-session-option-agent-args'

const AUTO_COMPACT_WINDOW_FLAG = '--autocompact'

export type AutoCompactWindowLaunchCheck =
  | { autoCompactWindow: string | undefined }
  | { refusal: { code: 'invalid_argument'; message: string } }

/** Checks a requested `--autocompact` and answers its stored spelling. An agent the caller cannot
 *  name yet (a configured alias) is checked where it resolves. */
export function checkLaunchAutoCompactWindow(
  agent: AgentType | null | undefined,
  requested: string | undefined
): AutoCompactWindowLaunchCheck {
  if (requested === undefined) {
    return { autoCompactWindow: undefined }
  }
  const autoCompactWindow = normalizeAutoCompactWindow(requested)
  if (autoCompactWindow === null) {
    return refuse(
      '--autocompact takes auto or a token count from 100k to 10m, such as 300k, 1m or 200000 (a bare 200 means 200k).'
    )
  }
  if (agent && agent !== 'claude') {
    return refuse(
      `--autocompact sets Claude's auto-compact window; agent ${agent} has none. Omit it, or pass --agent claude.`
    )
  }
  return { autoCompactWindow }
}

/** The window these launch options name; undefined when Claude's own settings decide. */
export function launchAutoCompactWindow(
  agent: AgentType,
  options: Readonly<Record<string, unknown>> | null | undefined
): string | undefined {
  const value = options?.[AUTO_COMPACT_WINDOW_OPTION_ID]
  return agent === 'claude' && typeof value === 'string' && value !== DEFAULT_AUTO_COMPACT_WINDOW
    ? (normalizeAutoCompactWindow(value) ?? undefined)
    : undefined
}

/** Launch options carrying only the window, for the launches that build the rest themselves. */
export function autoCompactWindowLaunchOption(
  agent: AgentType,
  options: Readonly<Record<string, unknown>> | null | undefined
): { [AUTO_COMPACT_WINDOW_OPTION_ID]?: string } {
  const value = launchAutoCompactWindow(agent, options)
  return value === undefined ? {} : { [AUTO_COMPACT_WINDOW_OPTION_ID]: value }
}

export function autoCompactWindowArgs(
  agent: AgentType,
  options: Readonly<Record<string, unknown>> | null | undefined
): string[] {
  const value = launchAutoCompactWindow(agent, options)
  return value === undefined ? [] : [AUTO_COMPACT_WINDOW_FLAG, value]
}

export function removeAutoCompactWindowArgs(
  agent: AgentType,
  tokens: readonly string[]
): readonly string[] {
  return removeAgentArgOption(agent, tokens, [AUTO_COMPACT_WINDOW_FLAG])
}

function refuse(message: string): AutoCompactWindowLaunchCheck {
  return { refusal: { code: 'invalid_argument', message } }
}
