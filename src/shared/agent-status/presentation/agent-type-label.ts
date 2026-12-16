import type { AgentType } from '../contracts/agent-status-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import { customAcpAgentName } from '../../agent-launch/catalog/custom-acp-agent-name'

// Share agent names across desktop and mobile; the extra keys are status-only aliases outside the launch catalog.
const WELL_KNOWN_LABELS: Record<string, string> = {
  ...TUI_AGENT_DISPLAY_NAMES,
  qodercli: 'Qoder CLI',
  qoderclicn: 'Qoder CLI China',
  dsb: 'DeepSeek Build'
}

export function formatAgentTypeLabel(
  agentType: AgentType | null | undefined,
  fallbackLabel = 'Agent'
): string {
  if (!agentType || agentType === 'unknown') {
    return fallbackLabel
  }
  if (agentType === 'custom-acp') {
    return customAcpAgentName() ?? WELL_KNOWN_LABELS[agentType]!
  }
  // Own-property check avoids Object.prototype hits like __proto__ or constructor.
  return Object.hasOwn(WELL_KNOWN_LABELS, agentType) ? WELL_KNOWN_LABELS[agentType]! : agentType
}
