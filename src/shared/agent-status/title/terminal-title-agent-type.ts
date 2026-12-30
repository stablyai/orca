import { collectExplicitAgentTitleEvidence, observerFrameStart } from './agent-title-evidence'
import { titleHasAgentName } from './agent-name-token-match'
import { CLAUDE_IDLE, containsAgentSpinnerGlyph } from './agent-title-glyphs'
import { computeAgentLabel } from './agent-title-identity'
import { getLeadingPiStateTitleBrand } from './providers/pi-state-title-marker'
import { PI_IDLE_COMPACTION_TITLE_RE } from './providers/pi-compatible-synthetic-title'
import { resolveCanonicalPaneAgentIdentity } from '../identity/pane-agent-identity-adapter'
import { memoizeTitleClassification } from './terminal-title-classification-memo'
import type { TerminalAgent } from '../identity/terminal-agent'

export function isPiMaintenance(title: string): boolean {
  return (
    title.includes(' ~ ') &&
    PI_IDLE_COMPACTION_TITLE_RE.test(title.slice(observerFrameStart(title)))
  )
}

/** Pure in `title` — memoized so repeated selector reads skip the regex ladder. */
const getRoutingAgentLabel: (title: string) => string | null = memoizeTitleClassification((title) =>
  computeAgentLabel(title, getLeadingPiStateTitleBrand)
)

const TITLE_LABEL_TO_AGENT: Partial<Record<string, TerminalAgent>> = {
  'DeepSeek Harness': 'dsh',
  'Claude Code': 'claude',
  OpenClaude: 'openclaude',
  Codex: 'codex',
  'Qoder CLI': 'qoder',
  'Qoder CLI CN': 'qoder-cn',
  'Qoder CLI China': 'qoder-cn',
  'Gemini CLI': 'gemini',
  'GitHub Copilot': 'copilot',
  Grok: 'grok',
  Devin: 'devin',
  ZCode: 'zcode',
  Jcode: 'jcode',
  Antigravity: 'antigravity',
  OpenCode: 'opencode',
  'OpenCode 2': 'opencode2',
  'MiMo Code': 'mimo-code',
  'MiniMax Code': 'minimax-code',
  Aider: 'aider',
  Cursor: 'cursor',
  Droid: 'droid',
  Hermes: 'hermes',
  'DeepSeek Build': 'dsb',
  Pi: 'pi',
  OMP: 'omp'
}

export function resolveTerminalTitleAgentType(title: string): TerminalAgent | null {
  const label = getRoutingAgentLabel(title)
  const parsed = label ? (TITLE_LABEL_TO_AGENT[label] ?? null) : null
  return resolveCanonicalPaneAgentIdentity({
    title,
    // Preserve this public parser’s legacy fallback; pane-identity consumers enforce the canonical resolver’s fence on raw titles.
    uncoveredFallback: { agent: parsed, titleOnly: false }
  }).agent
}

/** Activity and task mentions cannot establish identity for display or input routing. */
function computeExplicitTerminalTitleAgentType(title: string): TerminalAgent | null {
  return collectExplicitAgentTitleEvidence(title).agent
}

/** Pure in `title` — memoized so repeated selector reads skip the canonical/title parse. */
export const resolveExplicitTerminalTitleAgentType: (title: string) => TerminalAgent | null =
  memoizeTitleClassification(computeExplicitTerminalTitleAgentType)

/** Readiness and confirmed-shell cleanup retain their pre-existing title policy. */
function computeTerminalTitlePolicyAgentType(title: string): TerminalAgent | null {
  const agent = resolveTerminalTitleAgentType(title)
  const genericClaudeStatus =
    containsAgentSpinnerGlyph(title) ||
    title.startsWith(`${CLAUDE_IDLE} `) ||
    title === CLAUDE_IDLE ||
    title.startsWith('. ') ||
    title.startsWith('* ')
  return agent === 'claude' && genericClaudeStatus && !titleHasAgentName(title, 'claude')
    ? null
    : agent
}

export const resolveTerminalTitlePolicyAgentType: (title: string) => TerminalAgent | null =
  memoizeTitleClassification(computeTerminalTitlePolicyAgentType)
