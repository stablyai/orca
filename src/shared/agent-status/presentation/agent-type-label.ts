import type { AgentType } from '../contracts/agent-status-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'

// Share agent names across desktop and mobile; the extra keys are status-only aliases outside the launch catalog.
const WELL_KNOWN_LABELS: Record<string, string> = {
  ...TUI_AGENT_DISPLAY_NAMES,
  qodercli: 'Qoder CLI',
  qoderclicn: 'Qoder CLI China',
  dsb: 'DeepSeek Build'
}

let configuredAgentLabel: (agentType: string) => string | null = () => null

/** Names agents a process learns at runtime (custom ACP agents from settings); one per process. */
export function setConfiguredAgentLabelSource(source: (agentType: string) => string | null): void {
  configuredAgentLabel = source
}

export function formatAgentTypeLabel(
  agentType: AgentType | null | undefined,
  fallbackLabel = 'Agent'
): string {
  if (!agentType || agentType === 'unknown') {
    return fallbackLabel
  }
  // Own-property check avoids Object.prototype hits like __proto__ or constructor.
  return Object.hasOwn(WELL_KNOWN_LABELS, agentType)
    ? WELL_KNOWN_LABELS[agentType]!
    : (configuredAgentLabel(agentType) ?? agentType)
}
