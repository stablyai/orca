import type { AgentType } from '../contracts/agent-status-types'
import { customAcpAgentName } from '../../agent-launch/catalog/custom-acp-agent-name'

// Share agent names across desktop and mobile.
const WELL_KNOWN_LABELS: Record<string, string> = {
  claude: 'Claude',
  codebuddy: 'CodeBuddy',
  openclaude: 'OpenClaude',
  codex: 'Codex',
  qoder: 'Qoder CLI',
  qodercli: 'Qoder CLI',
  'qoder-cn': 'Qoder CLI China',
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
  dsh: 'DeepSeek Harness',
  dsb: 'DeepSeek Build',
  reasonix: 'Reasonix',
  jcode: 'Jcode',
  kiro: 'Kiro',
  'custom-acp': 'Custom ACP agent'
}

export function formatAgentTypeLabel(agentType: AgentType | null | undefined): string {
  if (!agentType || agentType === 'unknown') {
    return 'Agent'
  }
  if (agentType === 'custom-acp') {
    return customAcpAgentName() ?? WELL_KNOWN_LABELS[agentType]!
  }
  // Own-property check avoids Object.prototype hits like __proto__ or constructor.
  return Object.hasOwn(WELL_KNOWN_LABELS, agentType) ? WELL_KNOWN_LABELS[agentType]! : agentType
}
