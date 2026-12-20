import type { SessionOptionDescriptor } from '../../../native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'

export type AgentSessionInteractionMode = 'default' | 'plan'

export function isAgentSessionInteractionMode(
  value: unknown
): value is AgentSessionInteractionMode {
  return value === 'default' || value === 'plan'
}

export type OpenCodeAgentMenu = {
  currentValue?: string
  currentLabel?: string
  choices: { value: string; label: string }[]
}

export const openCodeDefaultAgents = [
  { value: 'default', label: 'Build' },
  { value: 'plan', label: 'Plan' }
]

export function isOpenCodeProvider(agent: string | undefined) {
  return agent === 'opencode' || agent === 'opencode2'
}

export function isOpenCodeMode(value: unknown): value is `opencode:${string}` {
  return (
    typeof value === 'string' &&
    value.startsWith('opencode:') &&
    value.length > 'opencode:'.length &&
    value.length <= 512
  )
}

export function effectiveInteractionMode(agent: string, value: unknown) {
  return acceptsInteractionMode(agent, value) ? value : ('default' as const)
}

export function acceptsInteractionMode(
  agent: string,
  value: unknown
): value is AgentSessionInteractionMode | `opencode:${string}` {
  return (
    isAgentSessionInteractionMode(value) || (isOpenCodeProvider(agent) && isOpenCodeMode(value))
  )
}

export function structuredAgentSessionInteractionDescriptor(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor | null {
  if (
    !state.interactionModeSupported &&
    !(isOpenCodeProvider(state.record.agent) && !state.optionsAnswerPresent)
  ) {
    return null
  }
  const tracked = state.record.values.interactionMode
  const openCode = isOpenCodeProvider(state.record.agent)
  const validMenuCurrent = acceptsInteractionMode(
    state.record.agent,
    state.openCodeAgents?.currentValue
  )
    ? state.openCodeAgents?.currentValue
    : undefined
  const hasUnencodableOpenCodeCurrent =
    openCode &&
    tracked?.value === undefined &&
    state.openCodeAgents !== undefined &&
    validMenuCurrent === undefined
  const currentValue = hasUnencodableOpenCodeCurrent
    ? undefined
    : effectiveInteractionMode(state.record.agent, tracked?.value ?? validMenuCurrent)
  return {
    id: 'interactionMode',
    label: openCode ? 'Agent' : 'Mode',
    description: openCode ? 'Applies to the next message' : 'Applies to the next turn',
    category: 'mode',
    kind: {
      type: 'select',
      ...(currentValue !== undefined ? { currentValue } : {}),
      ...(hasUnencodableOpenCodeCurrent && state.openCodeAgents?.currentLabel
        ? { placeholder: state.openCodeAgents.currentLabel }
        : {}),
      choices:
        openCode && state.openCodeAgents?.choices.length
          ? state.openCodeAgents.choices
          : openCodeDefaultAgents
    },
    valueSource: state.acceptedInputSources?.interactionMode
      ? (tracked?.source ?? 'dispatched')
      : hasUnencodableOpenCodeCurrent
        ? 'unknown'
        : 'default',
    transport: 'agent-session',
    settable: true
  }
}

export type AgentSessionInteractionCommand = {
  mode: AgentSessionInteractionMode
  token: '/plan' | '/default'
  prompt: string
}

/** Line-leading `/plan` (and Codex `/default`) with optional prompt text. */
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
    command === 'plan' ? 'plan' : command === 'default' && agent === 'codex' ? 'default' : null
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
