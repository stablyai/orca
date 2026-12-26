import type { SessionOptionDescriptor } from '../../../native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'

export type AgentSessionInteractionMode = 'default' | 'plan'

/** The longest mode id a chat lists, saves and sends; a longer one is never offered. */
export const AGENT_SESSION_INTERACTION_MODE_MAX_LENGTH = 256

export function isAgentSessionInteractionMode(
  value: unknown
): value is AgentSessionInteractionMode {
  return value === 'default' || value === 'plan'
}

/** One mode the agent lists itself; `value` is `default`/`plan` for Build/Plan, else its own id. */
export type AgentSessionInteractionModeChoice = {
  value: string
  label: string
  description?: string
}

const BUILD_AND_PLAN: readonly AgentSessionInteractionModeChoice[] = [
  { value: 'default', label: 'Build' },
  { value: 'plan', label: 'Plan' }
]

/** The mode a chat shows: its saved pick, else the mode the running agent reports. */
export function shownAgentSessionInteractionMode(
  saved: string | undefined,
  reported: string | undefined,
  agentModes: boolean
): string {
  if (saved === undefined) {
    return reported !== undefined && (agentModes || isAgentSessionInteractionMode(reported))
      ? reported
      : 'default'
  }
  return saved === 'plan' || (agentModes && saved !== '') ? saved : 'default'
}

export function structuredAgentSessionInteractionDescriptor(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor | null {
  if (!state.interactionModeSupported) {
    return null
  }
  const tracked = state.record.values.interactionMode?.value
  const listed = state.interactionModeChoices
  const currentValue = typeof tracked === 'string' && tracked !== '' ? tracked : 'default'
  const choices = listed?.length ? listed : BUILD_AND_PLAN
  return {
    id: 'interactionMode',
    label: 'Mode',
    description: 'Applies to the next turn',
    category: 'mode',
    kind: {
      type: 'select',
      currentValue,
      // A saved mode the agent no longer lists, or has not listed yet, stays shown under its own id.
      choices: choices.some((choice) => choice.value === currentValue)
        ? [...choices]
        : [...choices, { value: currentValue, label: currentValue }]
    },
    valueSource: state.acceptedInputSources?.interactionMode
      ? (state.record.values.interactionMode?.source ?? 'dispatched')
      : 'default',
    transport: 'agent-session',
    settable: true,
    // A saved agent mode at rest still names the agent's own picker until it lists its modes again.
    ...(listed?.length || !isAgentSessionInteractionMode(currentValue)
      ? { agentListedChoices: true }
      : {})
  }
}

/** Agents whose chat classifies a typed /default as a host mode command. */
export const INTERACTION_MODE_COMMAND_AGENTS: ReadonlySet<string> = new Set([
  'codex',
  'opencode',
  'opencode2'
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
