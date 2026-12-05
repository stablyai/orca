import type { OrcaYamlCleanup, OrcaYamlCleanupRules } from '../workspace-setup/orca-yaml-cleanup'

export const WORKSPACE_CLEANUP_POLICY_MIN_DAYS = 1
export const WORKSPACE_CLEANUP_POLICY_MAX_DAYS = 3650

/** 'uncommitted' keeps uncommitted and unpushed work; 'any-local-files' also keeps ignored files such as .env. */
export const WORKSPACE_CLEANUP_KEEP_WHEN_VALUES = ['uncommitted', 'any-local-files'] as const
export type WorkspaceCleanupKeepWhen = (typeof WORKSPACE_CLEANUP_KEEP_WHEN_VALUES)[number]

export const WORKSPACE_CLEANUP_INACTIVE_ACTIONS = ['delete', 'archive'] as const
export type WorkspaceCleanupInactiveAction = (typeof WORKSPACE_CLEANUP_INACTIVE_ACTIONS)[number]

// Branch policy is fixed: merged branches are deleted, unmerged ones kept.
export type WorkspaceCleanupRules = {
  botWorkspaces: { enabled: boolean }
  merged: { enabled: boolean }
  /** Days counted from the workspace's last activity. */
  unchanged: { enabled: boolean; afterDays: number }
  inactive: { enabled: boolean; afterDays: number; action: WorkspaceCleanupInactiveAction }
  automationRuns: { enabled: boolean }
  orchestrationWorkers: { enabled: boolean }
  keepWhen: WorkspaceCleanupKeepWhen
}

/** Wire input shape accepted from both current and older 5-rule paired clients. */
export type WorkspaceCleanupRulesInput = Omit<WorkspaceCleanupRules, 'botWorkspaces'> & {
  botWorkspaces?: { enabled: boolean }
}

export type WorkspaceCleanupPolicySettings = {
  /** Host-owned automatic cleanup rules; read through resolveWorkspaceCleanupPolicy. */
  workspaceCleanupPolicy?: WorkspaceCleanupRules
}

/** Absent inherits the global rules. Custom stores a full rule set; writers seed it from the inherited rules. */
export type RepoWorkspaceCleanupPolicy =
  | { mode: 'off' }
  | { mode: 'custom'; rules: WorkspaceCleanupRules }

export type ResolvedWorkspaceCleanupPolicy = {
  source: 'global' | 'project-off' | 'project-custom'
  rules: WorkspaceCleanupRules
  /** False while Orca cannot archive a workspace; the runner must skip an inactive rule set to archive. */
  inactiveActionSupported: boolean
}

export const WORKSPACE_CLEANUP_RULE_KEYS = [
  'botWorkspaces',
  'merged',
  'unchanged',
  'inactive',
  'automationRuns',
  'orchestrationWorkers'
] as const satisfies readonly Exclude<keyof WorkspaceCleanupRules, 'keepWhen'>[]

export const GENERAL_WORKSPACE_CLEANUP_RULE_KEYS = [
  'merged',
  'unchanged',
  'inactive',
  'automationRuns',
  'orchestrationWorkers'
] as const satisfies readonly Exclude<keyof WorkspaceCleanupRules, 'keepWhen' | 'botWorkspaces'>[]

export function hasEnabledWorkspaceCleanupRule(rules: WorkspaceCleanupRules): boolean {
  return WORKSPACE_CLEANUP_RULE_KEYS.some((key) => rules[key].enabled)
}

export function hasEnabledGeneralWorkspaceCleanupRule(rules: WorkspaceCleanupRules): boolean {
  return GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.some((key) => rules[key].enabled)
}

// Flip when workspace archiving exists.
export const WORKSPACE_ARCHIVE_SUPPORTED = false

export function getDefaultWorkspaceCleanupRules(): WorkspaceCleanupRules {
  return {
    botWorkspaces: { enabled: true },
    merged: { enabled: false },
    unchanged: { enabled: false, afterDays: 1 },
    inactive: { enabled: false, afterDays: 30, action: 'archive' },
    automationRuns: { enabled: false },
    orchestrationWorkers: { enabled: false },
    keepWhen: 'any-local-files'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRule(value: unknown, key: keyof WorkspaceCleanupRules): Record<string, unknown> {
  const rule = isRecord(value) ? value[key] : undefined
  return isRecord(rule) ? rule : {}
}

function normalizeEnabled(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function normalizeDays(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(
    WORKSPACE_CLEANUP_POLICY_MAX_DAYS,
    Math.max(WORKSPACE_CLEANUP_POLICY_MIN_DAYS, Math.round(value))
  )
}

function includesValue<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some((entry) => entry === value)
}

/** Repairs each field on its own; a missing or invalid field takes its default value. */
export function normalizeWorkspaceCleanupRules(value: unknown): WorkspaceCleanupRules {
  const defaults = getDefaultWorkspaceCleanupRules()
  const botWorkspaces = readRule(value, 'botWorkspaces')
  const merged = readRule(value, 'merged')
  const unchanged = readRule(value, 'unchanged')
  const inactive = readRule(value, 'inactive')
  const automationRuns = readRule(value, 'automationRuns')
  const orchestrationWorkers = readRule(value, 'orchestrationWorkers')
  const keepWhen = isRecord(value) ? value.keepWhen : undefined
  return {
    botWorkspaces: {
      enabled: normalizeEnabled(botWorkspaces.enabled, defaults.botWorkspaces.enabled)
    },
    merged: { enabled: normalizeEnabled(merged.enabled, defaults.merged.enabled) },
    unchanged: {
      enabled: normalizeEnabled(unchanged.enabled, defaults.unchanged.enabled),
      afterDays: normalizeDays(unchanged.afterDays, defaults.unchanged.afterDays)
    },
    inactive: {
      enabled: normalizeEnabled(inactive.enabled, defaults.inactive.enabled),
      afterDays: normalizeDays(inactive.afterDays, defaults.inactive.afterDays),
      action: includesValue(WORKSPACE_CLEANUP_INACTIVE_ACTIONS, inactive.action)
        ? inactive.action
        : defaults.inactive.action
    },
    automationRuns: {
      enabled: normalizeEnabled(automationRuns.enabled, defaults.automationRuns.enabled)
    },
    orchestrationWorkers: {
      enabled: normalizeEnabled(orchestrationWorkers.enabled, defaults.orchestrationWorkers.enabled)
    },
    keepWhen: includesValue(WORKSPACE_CLEANUP_KEEP_WHEN_VALUES, keepWhen)
      ? keepWhen
      : defaults.keepWhen
  }
}

/** Preserves an existing `botWorkspaces` choice when an older paired client writes the 5-rule shape. */
export function mergeWorkspaceCleanupRulesInput(
  existing: WorkspaceCleanupRules | undefined,
  incoming: unknown
): WorkspaceCleanupRules {
  const normalized = normalizeWorkspaceCleanupRules(incoming)
  if (
    existing !== undefined &&
    isRecord(incoming) &&
    (!Object.hasOwn(incoming, 'botWorkspaces') || incoming.botWorkspaces === undefined)
  ) {
    return { ...normalized, botWorkspaces: { enabled: existing.botWorkspaces.enabled } }
  }
  return normalized
}

export function normalizeRepoWorkspaceCleanupPolicy(
  value: unknown,
  existing?: RepoWorkspaceCleanupPolicy,
  globalRules?: WorkspaceCleanupRules
): RepoWorkspaceCleanupPolicy | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (value.mode === 'off') {
    return { mode: 'off' }
  }
  if (value.mode === 'custom') {
    const fallbackGlobal = globalRules ?? getDefaultWorkspaceCleanupRules()
    const baseRules =
      existing?.mode === 'custom'
        ? existing.rules
        : existing?.mode === 'off'
          ? withEveryRuleOff(fallbackGlobal)
          : fallbackGlobal
    return { mode: 'custom', rules: mergeWorkspaceCleanupRulesInput(baseRules, value.rules) }
  }
  return undefined
}

/** The same rules with every rule off; thresholds and protections are kept. */
export function withEveryRuleOff(rules: WorkspaceCleanupRules): WorkspaceCleanupRules {
  return {
    botWorkspaces: { enabled: false },
    merged: { enabled: false },
    unchanged: { ...rules.unchanged, enabled: false },
    inactive: { ...rules.inactive, enabled: false },
    automationRuns: { enabled: false },
    orchestrationWorkers: { enabled: false },
    keepWhen: rules.keepWhen
  }
}

function withArchiveSupport(
  source: ResolvedWorkspaceCleanupPolicy['source'],
  rules: WorkspaceCleanupRules
): ResolvedWorkspaceCleanupPolicy {
  return {
    source,
    rules,
    inactiveActionSupported: rules.inactive.action !== 'archive' || WORKSPACE_ARCHIVE_SUPPORTED
  }
}

function mergeYamlCleanupRules(
  base: WorkspaceCleanupRules,
  yamlRules: OrcaYamlCleanupRules
): WorkspaceCleanupRules {
  return {
    botWorkspaces: {
      enabled: yamlRules.botWorkspaces?.enabled ?? base.botWorkspaces.enabled
    },
    merged: {
      enabled: yamlRules.merged?.enabled ?? base.merged.enabled
    },
    unchanged: {
      enabled: yamlRules.unchanged?.enabled ?? base.unchanged.enabled,
      afterDays: yamlRules.unchanged?.afterDays ?? base.unchanged.afterDays
    },
    inactive: {
      enabled: yamlRules.inactive?.enabled ?? base.inactive.enabled,
      afterDays: yamlRules.inactive?.afterDays ?? base.inactive.afterDays,
      action: yamlRules.inactive?.action ?? base.inactive.action
    },
    automationRuns: {
      enabled: yamlRules.automationRuns?.enabled ?? base.automationRuns.enabled
    },
    orchestrationWorkers: {
      enabled: yamlRules.orchestrationWorkers?.enabled ?? base.orchestrationWorkers.enabled
    },
    keepWhen: yamlRules.keepWhen ?? base.keepWhen
  }
}

export const UNREADABLE_ORCA_YAML_CLEANUP = { status: 'error' } as const
export type WorkspaceCleanupYamlSource =
  | OrcaYamlCleanup
  | typeof UNREADABLE_ORCA_YAML_CLEANUP
  | null
  | undefined

/** The one place that decides which cleanup rules apply to a project's workspaces. Inputs are store-normalized. */
export function resolveWorkspaceCleanupPolicy(
  settings: { workspaceCleanupPolicy?: WorkspaceCleanupRules },
  repo: { workspaceCleanupPolicy?: RepoWorkspaceCleanupPolicy } | null | undefined,
  yamlCleanup?: WorkspaceCleanupYamlSource
): ResolvedWorkspaceCleanupPolicy {
  // Absent only on settings objects built before load normalization ran.
  const globalRules = settings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  const override = repo?.workspaceCleanupPolicy
  if (override?.mode === 'custom') {
    return withArchiveSupport('project-custom', override.rules)
  }
  if (override?.mode === 'off') {
    return withArchiveSupport('project-off', withEveryRuleOff(globalRules))
  }
  if (yamlCleanup && 'status' in yamlCleanup && yamlCleanup.status === 'error') {
    // Fail closed when orca.yaml cannot be read or parsed so a project-disabled rule never falls back to global removal.
    return withArchiveSupport('project-off', withEveryRuleOff(globalRules))
  }
  if (yamlCleanup && !('status' in yamlCleanup) && yamlCleanup.rules) {
    return withArchiveSupport(
      'project-custom',
      mergeYamlCleanupRules(globalRules, yamlCleanup.rules)
    )
  }
  return withArchiveSupport('global', globalRules)
}
