import {
  WORKSPACE_CLEANUP_INACTIVE_ACTIONS,
  WORKSPACE_CLEANUP_KEEP_WHEN_VALUES,
  WORKSPACE_CLEANUP_POLICY_MAX_DAYS,
  WORKSPACE_CLEANUP_POLICY_MIN_DAYS,
  type WorkspaceCleanupInactiveAction,
  type WorkspaceCleanupKeepWhen
} from '../workspace-cleanup/workspace-cleanup-policy'

export type OrcaYamlCleanupRules = {
  botWorkspaces?: { enabled: boolean }
  merged?: { enabled: boolean }
  unchanged?: { enabled?: boolean; afterDays?: number }
  inactive?: {
    enabled?: boolean
    afterDays?: number
    action?: WorkspaceCleanupInactiveAction
  }
  automationRuns?: { enabled: boolean }
  orchestrationWorkers?: { enabled: boolean }
  keepWhen?: WorkspaceCleanupKeepWhen
}

export type OrcaYamlCleanup = {
  rules?: OrcaYamlCleanupRules
  regenerable?: string[]
}

const MAX_REGENERABLE_PATTERNS = 64
const MAX_REGENERABLE_PATTERN_LENGTH = 200

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizePositiveDays(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return undefined
  }
  return value >= WORKSPACE_CLEANUP_POLICY_MIN_DAYS && value <= WORKSPACE_CLEANUP_POLICY_MAX_DAYS
    ? value
    : undefined
}

function normalizeBooleanRule(value: unknown): { enabled: boolean } | undefined {
  if (typeof value === 'boolean') {
    return { enabled: value }
  }
  if (isRecord(value) && typeof value.enabled === 'boolean') {
    return { enabled: value.enabled }
  }
  return undefined
}

function normalizeTimedRule(
  value: unknown,
  allowAction: true
): OrcaYamlCleanupRules['inactive'] | undefined
function normalizeTimedRule(
  value: unknown,
  allowAction: false
): OrcaYamlCleanupRules['unchanged'] | undefined
function normalizeTimedRule(
  value: unknown,
  allowAction: boolean
): OrcaYamlCleanupRules['inactive'] | OrcaYamlCleanupRules['unchanged'] | undefined {
  if (typeof value === 'boolean') {
    return { enabled: value }
  }
  if (typeof value === 'number') {
    const afterDays = normalizePositiveDays(value)
    return afterDays !== undefined ? { enabled: true, afterDays } : undefined
  }
  if (!isRecord(value)) {
    return undefined
  }
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : undefined
  const afterDays = normalizePositiveDays(value.afterDays)
  const action =
    allowAction && typeof value.action === 'string'
      ? WORKSPACE_CLEANUP_INACTIVE_ACTIONS.find((entry) => entry === value.action)
      : undefined
  if (enabled === undefined && afterDays === undefined && action === undefined) {
    return undefined
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(afterDays !== undefined ? { afterDays } : {}),
    ...(action !== undefined ? { action } : {})
  }
}

function normalizeCleanupRules(value: unknown): OrcaYamlCleanupRules | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const botWorkspaces = normalizeBooleanRule(value.botWorkspaces)
  const merged = normalizeBooleanRule(value.merged)
  const unchanged = normalizeTimedRule(value.unchanged, false)
  const inactive = normalizeTimedRule(value.inactive, true)
  const automationRuns = normalizeBooleanRule(value.automationRuns)
  const orchestrationWorkers = normalizeBooleanRule(value.orchestrationWorkers)
  const keepWhen =
    typeof value.keepWhen === 'string'
      ? WORKSPACE_CLEANUP_KEEP_WHEN_VALUES.find((entry) => entry === value.keepWhen)
      : undefined

  const rules: OrcaYamlCleanupRules = {
    ...(botWorkspaces ? { botWorkspaces } : {}),
    ...(merged ? { merged } : {}),
    ...(unchanged ? { unchanged } : {}),
    ...(inactive ? { inactive } : {}),
    ...(automationRuns ? { automationRuns } : {}),
    ...(orchestrationWorkers ? { orchestrationWorkers } : {}),
    ...(keepWhen ? { keepWhen } : {})
  }
  return Object.keys(rules).length > 0 ? rules : undefined
}

export function normalizeCleanupRegenerablePattern(entry: unknown): string | null {
  if (typeof entry !== 'string') {
    return null
  }
  let normalized = entry.trim().replaceAll('\\', '/').replaceAll(/\/+/g, '/')
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2)
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1)
  }
  if (
    !normalized ||
    normalized.length > MAX_REGENERABLE_PATTERN_LENGTH ||
    normalized.startsWith('/') ||
    normalized.includes('\0')
  ) {
    return null
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null
  }
  return normalized
}

function normalizeRegenerableList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of value) {
    const normalized = normalizeCleanupRegenerablePattern(entry)
    if (!normalized || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    result.push(normalized)
    if (result.length >= MAX_REGENERABLE_PATTERNS) {
      break
    }
  }
  return result.length > 0 ? result : undefined
}

export function normalizeOrcaYamlCleanup(value: unknown): OrcaYamlCleanup | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const rules = normalizeCleanupRules(value.rules)
  const regenerable = normalizeRegenerableList(value.regenerable)
  if (!rules && !regenerable) {
    return undefined
  }
  return {
    ...(rules ? { rules } : {}),
    ...(regenerable ? { regenerable } : {})
  }
}
