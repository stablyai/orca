import type { AgentType } from '../contracts/agent-status-types'
import { CLOUD_CHAT_AGENTS, cloudChatProvider } from '../../agent-launch/cloud/cloud-chat-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import { resolveCustomAgentLabel } from './custom-agent-label-registry'

// Share agent names across desktop and mobile; the extra keys are status-only aliases outside the launch catalog.
const WELL_KNOWN_LABELS: Record<string, string> = {
  ...TUI_AGENT_DISPLAY_NAMES,
  qodercli: 'Qoder CLI',
  qoderclicn: 'Qoder CLI China',
  dsb: 'DeepSeek Build',
  ...Object.fromEntries(CLOUD_CHAT_AGENTS.map((agent) => [agent, cloudChatProvider(agent).label]))
}

const SLUG_AGENT_PATTERN = /^[a-z][a-z0-9_-]*$/
const UPPERCASE_TOKENS = new Set(['acp', 'ai', 'cli', 'glm', 'mcp', 'sdk'])

function humanizeAgentSlug(slug: string): string {
  const stripped = slug.startsWith('custom-') ? slug.slice('custom-'.length) : slug
  if (!stripped) {
    return 'Agent'
  }
  if (Object.hasOwn(WELL_KNOWN_LABELS, stripped)) {
    return WELL_KNOWN_LABELS[stripped]!
  }
  return stripped
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) =>
      UPPERCASE_TOKENS.has(part) ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)
    )
    .join(' ')
}

export function formatAgentTypeLabel(
  agentType: AgentType | null | undefined,
  fallbackLabel = 'Agent',
  options?: { ignoreCustomRegistry?: boolean }
): string {
  if (!agentType || agentType === 'unknown') {
    return fallbackLabel
  }
  // Own-property check avoids Object.prototype hits like __proto__ or constructor.
  if (Object.hasOwn(WELL_KNOWN_LABELS, agentType)) {
    return WELL_KNOWN_LABELS[agentType]!
  }
  if (!options?.ignoreCustomRegistry) {
    const customLabel = resolveCustomAgentLabel(agentType)
    if (customLabel) {
      return customLabel
    }
  }
  return SLUG_AGENT_PATTERN.test(agentType) ? humanizeAgentSlug(agentType) : agentType
}
