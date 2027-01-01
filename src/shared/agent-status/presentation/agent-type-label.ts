import type { AgentType } from '../contracts/agent-status-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import { resolveCustomAgentLabel } from './custom-agent-label-registry'

// Share agent names across desktop and mobile; the extra keys are status-only aliases outside the launch catalog.
const WELL_KNOWN_LABELS: Record<string, string> = {
  ...TUI_AGENT_DISPLAY_NAMES,
  qodercli: 'Qoder CLI',
  qoderclicn: 'Qoder CLI China',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  amp: 'Amp',
  copilot: 'GitHub Copilot',
  opencode: 'OpenCode',
  opencode2: 'OpenCode 2',
  'mimo-code': 'MiMo Code',
  kilo: 'Kilocode',
  cline: 'Cline',
  'minimax-code': 'MiniMax Code',
  cursor: 'Cursor',
  aider: 'Aider',
  pi: 'Pi',
  omp: 'OMP',
  'prime-agent': 'Prime Agent',
  droid: 'Droid',
  'command-code': 'Command Code',
  grok: 'Grok',
  hermes: 'Hermes',
  goose: 'Goose',
  devin: 'Devin',
  ante: 'Ante',
  trae: 'Trae',
  kimi: 'Kimi',
  muse: 'Muse',
  zcode: 'ZCode',
  oortcodex: 'OortCodex',
  dsh: 'DeepSeek Harness',
  dsb: 'DeepSeek Build',
  reasonix: 'Reasonix',
  jcode: 'Jcode',
  kiro: 'Kiro'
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
  fallbackLabel = 'Agent'
): string {
  if (!agentType || agentType === 'unknown') {
    return fallbackLabel
  }
  // Own-property check avoids Object.prototype hits like __proto__ or constructor.
  if (Object.hasOwn(WELL_KNOWN_LABELS, agentType)) {
    return WELL_KNOWN_LABELS[agentType]!
  }
  const customLabel = resolveCustomAgentLabel(agentType)
  if (customLabel) {
    return customLabel
  }
  return SLUG_AGENT_PATTERN.test(agentType) ? humanizeAgentSlug(agentType) : agentType
}
