import { isPlainRecord } from '../validation/plain-record'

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
  includeHiddenExternalWorktrees?: boolean
}

/** Wire input shape accepted from both current and older 5-rule paired clients. */
export type WorkspaceCleanupRulesInput = Omit<WorkspaceCleanupRules, 'botWorkspaces'> & {
  botWorkspaces?: { enabled: boolean }
}

export type HostWorkspaceCleanupRulesRead =
  | { supported: false }
  | {
      supported: true
      rules: WorkspaceCleanupRules
      supportsBotWorkspaces: boolean
      supportsHiddenExternalWorktrees: boolean
    }

export type WorkspaceCleanupPolicySettings = {
  /** Host-owned automatic cleanup rules; read through resolveWorkspaceCleanupPolicy. */
  workspaceCleanupPolicy?: WorkspaceCleanupRules
}

/** Absent inherits the global rules. Custom stores a full rule set; writers seed it from the inherited rules. */
export type RepoWorkspaceCleanupPolicy =
  | { mode: 'off' }
  | { mode: 'custom'; rules: WorkspaceCleanupRules }

/** Hypothetical per-project policy for read-only preview; `null` previews inheriting global rules. */
export type WorkspaceCleanupRepoOverride = {
  repoId: string
  policy: RepoWorkspaceCleanupPolicy | null
}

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
] as const satisfies readonly Exclude<
  keyof WorkspaceCleanupRules,
  'keepWhen' | 'includeHiddenExternalWorktrees'
>[]

export const GENERAL_WORKSPACE_CLEANUP_RULE_KEYS = [
  'merged',
  'unchanged',
  'inactive',
  'automationRuns',
  'orchestrationWorkers'
] as const satisfies readonly Exclude<
  keyof WorkspaceCleanupRules,
  'keepWhen' | 'botWorkspaces' | 'includeHiddenExternalWorktrees'
>[]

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
    inactive: { enabled: false, afterDays: 30, action: 'delete' },
    automationRuns: { enabled: false },
    orchestrationWorkers: { enabled: false },
    keepWhen: 'any-local-files',
    includeHiddenExternalWorktrees: false
  }
}

function readRule(value: unknown, key: keyof WorkspaceCleanupRules): Record<string, unknown> {
  const rule = isPlainRecord(value) ? value[key] : undefined
  return isPlainRecord(rule) ? rule : {}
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

const WORKSPACE_CLEANUP_POLICY_KEYS = new Set([
  'botWorkspaces',
  'merged',
  'unchanged',
  'inactive',
  'automationRuns',
  'orchestrationWorkers',
  'keepWhen',
  'includeHiddenExternalWorktrees'
])

const hasExactKeys = (v: unknown, allowed: readonly string[]): v is Record<string, unknown> => {
  if (!isPlainRecord(v)) {
    return false
  }
  const keys = Object.keys(v)
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key))
}

const isStrictBoolRule = (v: unknown): v is { enabled: boolean } =>
  hasExactKeys(v, ['enabled']) && typeof v.enabled === 'boolean'

const isStrictDays = (v: unknown): v is number =>
  typeof v === 'number' &&
  Number.isInteger(v) &&
  v >= WORKSPACE_CLEANUP_POLICY_MIN_DAYS &&
  v <= WORKSPACE_CLEANUP_POLICY_MAX_DAYS

const isStrictUnchangedRule = (v: unknown): v is { enabled: boolean; afterDays: number } =>
  hasExactKeys(v, ['enabled', 'afterDays']) &&
  typeof v.enabled === 'boolean' &&
  isStrictDays(v.afterDays)

const isStrictInactiveRule = (
  v: unknown
): v is { enabled: boolean; afterDays: number; action: WorkspaceCleanupInactiveAction } =>
  hasExactKeys(v, ['enabled', 'afterDays', 'action']) &&
  typeof v.enabled === 'boolean' &&
  isStrictDays(v.afterDays) &&
  includesValue(WORKSPACE_CLEANUP_INACTIVE_ACTIONS, v.action)

/** Omits newer keys when talking to an older host whose strict schema rejects them. */
export function serializeWorkspaceCleanupRulesForHost(
  rules: WorkspaceCleanupRules,
  supportsBotWorkspaces: boolean,
  supportsHiddenExternalWorktrees = supportsBotWorkspaces
): WorkspaceCleanupRulesInput {
  const { botWorkspaces, includeHiddenExternalWorktrees, ...legacyRules } = rules
  return {
    ...legacyRules,
    ...(supportsBotWorkspaces ? { botWorkspaces } : {}),
    ...(supportsHiddenExternalWorktrees
      ? { includeHiddenExternalWorktrees: includeHiddenExternalWorktrees === true }
      : {})
  }
}

/** Validates wire `settings.workspaceCleanupPolicy` strictly; fails closed on absent or malformed values. */
export function readHostWorkspaceCleanupRules(
  settings: { workspaceCleanupPolicy?: unknown } | null | undefined
): HostWorkspaceCleanupRulesRead {
  const raw = isPlainRecord(settings) ? settings.workspaceCleanupPolicy : undefined
  if (
    !isPlainRecord(raw) ||
    !Object.keys(raw).every((key) => WORKSPACE_CLEANUP_POLICY_KEYS.has(key))
  ) {
    return { supported: false }
  }
  const bot = Object.hasOwn(raw, 'botWorkspaces') ? raw.botWorkspaces : undefined
  const includeHidden = Object.hasOwn(raw, 'includeHiddenExternalWorktrees')
    ? raw.includeHiddenExternalWorktrees
    : undefined
  const { merged, unchanged, inactive, automationRuns, orchestrationWorkers, keepWhen } = raw
  if (
    (bot !== undefined && !isStrictBoolRule(bot)) ||
    (includeHidden !== undefined && typeof includeHidden !== 'boolean') ||
    !isStrictBoolRule(merged) ||
    !isStrictUnchangedRule(unchanged) ||
    !isStrictInactiveRule(inactive) ||
    !isStrictBoolRule(automationRuns) ||
    !isStrictBoolRule(orchestrationWorkers) ||
    !includesValue(WORKSPACE_CLEANUP_KEEP_WHEN_VALUES, keepWhen)
  ) {
    return { supported: false }
  }
  // Keep an older remote host's stored 'archive' action so unrelated saves cannot silently enable deletion.
  const rules: WorkspaceCleanupRules = {
    botWorkspaces: { enabled: bot ? bot.enabled : false },
    merged: { enabled: merged.enabled },
    unchanged: { enabled: unchanged.enabled, afterDays: unchanged.afterDays },
    inactive: { enabled: inactive.enabled, afterDays: inactive.afterDays, action: inactive.action },
    automationRuns: { enabled: automationRuns.enabled },
    orchestrationWorkers: { enabled: orchestrationWorkers.enabled },
    keepWhen,
    includeHiddenExternalWorktrees: includeHidden === true
  }
  return {
    supported: true,
    supportsBotWorkspaces: bot !== undefined,
    supportsHiddenExternalWorktrees: includeHidden !== undefined,
    rules
  }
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
  const keepWhen = isPlainRecord(value) ? value.keepWhen : undefined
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
      action:
        includesValue(WORKSPACE_CLEANUP_INACTIVE_ACTIONS, inactive.action) &&
        (inactive.action !== 'archive' || WORKSPACE_ARCHIVE_SUPPORTED)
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
      : defaults.keepWhen,
    includeHiddenExternalWorktrees:
      isPlainRecord(value) && value.includeHiddenExternalWorktrees === true
  }
}

/** Preserves existing newer choices when an older paired client writes an older rule shape. */
export function mergeWorkspaceCleanupRulesInput(
  existing: WorkspaceCleanupRules | undefined,
  incoming: unknown
): WorkspaceCleanupRules {
  const normalized = normalizeWorkspaceCleanupRules(incoming)
  if (existing === undefined || !isPlainRecord(incoming)) {
    return normalized
  }
  const keepBot = !Object.hasOwn(incoming, 'botWorkspaces') || incoming.botWorkspaces === undefined
  const keepHidden =
    !Object.hasOwn(incoming, 'includeHiddenExternalWorktrees') ||
    incoming.includeHiddenExternalWorktrees === undefined
  return {
    ...normalized,
    botWorkspaces: keepBot ? { enabled: existing.botWorkspaces.enabled } : normalized.botWorkspaces,
    includeHiddenExternalWorktrees: keepHidden
      ? existing.includeHiddenExternalWorktrees === true
      : normalized.includeHiddenExternalWorktrees
  }
}

export function normalizeRepoWorkspaceCleanupPolicy(
  value: unknown,
  existing?: RepoWorkspaceCleanupPolicy,
  globalRules?: WorkspaceCleanupRules
): RepoWorkspaceCleanupPolicy | undefined {
  if (!isPlainRecord(value)) {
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
    keepWhen: rules.keepWhen,
    includeHiddenExternalWorktrees: rules.includeHiddenExternalWorktrees === true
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

/** The one place that decides which cleanup rules apply to a project's workspaces. Inputs are store-normalized. */
export function resolveWorkspaceCleanupPolicy(
  settings: { workspaceCleanupPolicy?: WorkspaceCleanupRules },
  repo: { workspaceCleanupPolicy?: RepoWorkspaceCleanupPolicy } | null | undefined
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
  return withArchiveSupport('global', globalRules)
}
