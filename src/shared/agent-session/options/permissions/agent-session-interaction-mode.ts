import type { SessionOptionDescriptor } from '../../../native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'

export type AgentSessionInteractionMode = 'default' | 'plan'

export function isAgentSessionInteractionMode(
  value: unknown
): value is AgentSessionInteractionMode {
  return value === 'default' || value === 'plan'
}

export function structuredAgentSessionInteractionDescriptor(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor | null {
  if (!state.interactionModeSupported) {
    return null
  }
  const tracked = state.record.values.interactionMode
  return {
    id: 'interactionMode',
    label: 'Mode',
    description: 'Applies to the next turn',
    category: 'mode',
    kind: {
      type: 'select',
      currentValue: isAgentSessionInteractionMode(tracked?.value) ? tracked.value : 'default',
      choices: [
        { value: 'default', label: 'Build' },
        { value: 'plan', label: 'Plan' }
      ]
    },
    valueSource: state.acceptedInputSources?.interactionMode
      ? (tracked?.source ?? 'dispatched')
      : 'default',
    transport: 'agent-session',
    settable: true
  }
}

/** Agents whose chat host takes Plan mode, known before its first options answer. */
export const PLAN_MODE_AGENTS: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'copilot',
  'kilo',
  'mimo-code',
  'minimax-code',
  'opencode',
  'opencode2',
  'zcode'
])

/** Agents whose chat classifies a typed /default as a host mode command. */
export const INTERACTION_MODE_COMMAND_AGENTS: ReadonlySet<string> = new Set([
  'codex',
  'copilot',
  'kilo',
  'mimo-code',
  'minimax-code',
  'opencode',
  'opencode2',
  'zcode'
])

export type AgentSessionInteractionCommand = {
  mode: AgentSessionInteractionMode
  token: '/plan' | '/default'
  prompt: string
}

/** Line-leading `/plan` (and `/default` on mode-command agents) with optional prompt text. */
export function parseAgentSessionInteractionCommand(
  agent: string,
  draft: string
): AgentSessionInteractionCommand | null {
  if (!draft.startsWith('/')) {
    return null
  }
  const match = /^\/([^\s]+)(?:[^\S\r\n]*\r?\n([\s\S]*)|[^\S\r\n]+([\s\S]*))?$/.exec(
    draft.trimEnd()
  )
  if (!match) {
    return null
  }
  const command = match[1]!.toLowerCase()
  const mode: AgentSessionInteractionMode | null =
    command === 'plan'
      ? 'plan'
      : command === 'default' && INTERACTION_MODE_COMMAND_AGENTS.has(agent)
        ? 'default'
        : null
  if (mode === null) {
    return null
  }
  const prompt =
    match[2] !== undefined
      ? match[2].replace(/^(?:[^\S\r\n]*\r?\n)+/, '')
      : (match[3]?.trimStart() ?? '')
  return {
    mode,
    token: mode === 'plan' ? '/plan' : '/default',
    prompt
  }
}

/** Exact commands only; skill picks and unsupported hosts are classified by the caller. */
export function agentSessionInteractionCommand(
  agent: string,
  draft: string
): AgentSessionInteractionMode | null {
  const parsed = parseAgentSessionInteractionCommand(agent, draft)
  return parsed !== null && parsed.prompt === '' ? parsed.mode : null
}

/** A staged cross-agent switch keeps the running session's interaction mode off the composer until handoff. */
export function structuredAgentSessionComposerSnapshot(
  snapshot: SessionOptionDescriptor[],
  switchingAgent: boolean
): SessionOptionDescriptor[] {
  return switchingAgent && snapshot.some((entry) => entry.id === 'interactionMode')
    ? snapshot.filter((entry) => entry.id !== 'interactionMode')
    : snapshot
}
