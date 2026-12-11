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

/** Agents whose chat classifies a typed /default as a host mode command. */
export const INTERACTION_MODE_COMMAND_AGENTS: ReadonlySet<string> = new Set([
  'codex',
  'opencode',
  'opencode2'
])

/** Exact commands only; skill picks and unsupported hosts are classified by the caller. */
export function agentSessionInteractionCommand(
  agent: string,
  draft: string
): AgentSessionInteractionMode | null {
  draft = draft.trimEnd()
  if (draft === '/plan') {
    return 'plan'
  }
  return draft === '/default' && INTERACTION_MODE_COMMAND_AGENTS.has(agent) ? 'default' : null
}
