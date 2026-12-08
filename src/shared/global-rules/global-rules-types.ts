import type { TuiAgent } from '../agent-launch/catalog/tui-agent'

export const GLOBAL_RULES_TARGET_IDS = [
  'claude',
  'codex',
  'gemini',
  'opencode',
  'copilot',
  'qwen-code',
  'droid',
  'amp',
  'pi',
  'goose'
] as const

export type GlobalRulesTargetId = (typeof GLOBAL_RULES_TARGET_IDS)[number]

const GLOBAL_RULES_TARGET_ID_SET: ReadonlySet<string> = new Set(GLOBAL_RULES_TARGET_IDS)

export function isGlobalRulesTargetId(value: string): value is GlobalRulesTargetId {
  return GLOBAL_RULES_TARGET_ID_SET.has(value)
}

export type GlobalRulesTargetSpec = {
  readonly id: GlobalRulesTargetId
  readonly displayName: string
  /** Orca agent IDs that read this global rules file. */
  readonly agents: readonly TuiAgent[]
  /** Representative agent icon for the row. */
  readonly iconAgent: TuiAgent
  /** Short human-readable default location hint (before host env expansion). */
  readonly defaultDisplayPath: string
}

export const GLOBAL_RULES_TARGETS: readonly GlobalRulesTargetSpec[] = Object.freeze([
  {
    id: 'claude',
    displayName: 'Claude Code',
    agents: ['claude'],
    iconAgent: 'claude',
    defaultDisplayPath: '~/.claude/CLAUDE.md'
  },
  {
    id: 'codex',
    displayName: 'Codex',
    agents: ['codex'],
    iconAgent: 'codex',
    defaultDisplayPath: '~/.codex/AGENTS.md'
  },
  {
    id: 'gemini',
    displayName: 'Antigravity & Gemini CLI',
    agents: ['antigravity', 'gemini'],
    iconAgent: 'antigravity',
    defaultDisplayPath: '~/.gemini/GEMINI.md'
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    agents: ['opencode', 'opencode2'],
    iconAgent: 'opencode',
    defaultDisplayPath: '~/.config/opencode/AGENTS.md'
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot',
    agents: ['copilot'],
    iconAgent: 'copilot',
    defaultDisplayPath: '~/.copilot/copilot-instructions.md'
  },
  {
    id: 'qwen-code',
    displayName: 'Qwen Code',
    agents: ['qwen-code'],
    iconAgent: 'qwen-code',
    defaultDisplayPath: '~/.qwen/QWEN.md'
  },
  {
    id: 'droid',
    displayName: 'Droid',
    agents: ['droid'],
    iconAgent: 'droid',
    defaultDisplayPath: '~/.factory/AGENTS.md'
  },
  {
    id: 'amp',
    displayName: 'Amp',
    agents: ['amp'],
    iconAgent: 'amp',
    defaultDisplayPath: '~/.config/amp/AGENTS.md'
  },
  {
    id: 'pi',
    displayName: 'Pi',
    agents: ['pi'],
    iconAgent: 'pi',
    defaultDisplayPath: '~/.pi/agent/AGENTS.md'
  },
  {
    id: 'goose',
    displayName: 'Goose',
    agents: ['goose'],
    iconAgent: 'goose',
    defaultDisplayPath: '~/.config/goose/.goosehints'
  }
])

export type GlobalRulesTargetStatus =
  | 'linked'
  | 'copied'
  | 'stale-copy'
  | 'unlinked'
  | 'conflict'
  | 'error'

export type GlobalRulesConflictResolution = 'refuse' | 'backup-and-replace' | 'import-and-replace'

export type GlobalRulesTargetState = {
  id: GlobalRulesTargetId
  displayName: string
  agents: TuiAgent[]
  detectedAgents: TuiAgent[]
  iconAgent: TuiAgent
  installed: boolean
  targetPath: string
  displayPath: string
  status: GlobalRulesTargetStatus
  linkMode?: 'symlink' | 'copy' | 'canonical'
  conflictPreview?: string
  error?: string
}

export type GlobalRulesState = {
  canonicalPath: string
  canonicalDisplayPath: string
  backupDisplayPath: string
  exists: boolean
  content: string
  updatedAtMs: number | null
  targets: GlobalRulesTargetState[]
}

export type GlobalRulesMutationResult = {
  state: GlobalRulesState
  backupPath?: string
  backupDisplayPath?: string
}
