import type { WorkspaceCleanupRules } from './workspace-cleanup-policy'

export const RECOMMENDED_INACTIVE_AFTER_DAYS = 7

/** Balanced one-toggle preset: clean finished/idle workspaces while keeping uncommitted work and unmerged branches. */
export function getRecommendedWorkspaceCleanupRules(
  supportsBotWorkspaces = true
): WorkspaceCleanupRules {
  return {
    botWorkspaces: { enabled: supportsBotWorkspaces },
    merged: { enabled: true },
    unchanged: { enabled: true, afterDays: 1 },
    inactive: { enabled: true, afterDays: RECOMMENDED_INACTIVE_AFTER_DAYS, action: 'delete' },
    automationRuns: { enabled: true },
    orchestrationWorkers: { enabled: true },
    keepWhen: 'uncommitted'
  }
}

/** Disables all automatic workspace cleanup rules while preserving the user's configured thresholds and protection choice. */
export function getDisabledWorkspaceCleanupRules(
  base: WorkspaceCleanupRules
): WorkspaceCleanupRules {
  return {
    ...base,
    botWorkspaces: { enabled: false },
    merged: { enabled: false },
    unchanged: { ...base.unchanged, enabled: false },
    inactive: { ...base.inactive, enabled: false },
    automationRuns: { enabled: false },
    orchestrationWorkers: { enabled: false }
  }
}

export function isFullRecommendedCleanupEnabled(
  rules: WorkspaceCleanupRules,
  supportsBotWorkspaces = true
): boolean {
  return (
    (!supportsBotWorkspaces || rules.botWorkspaces.enabled) &&
    rules.merged.enabled &&
    rules.unchanged.enabled &&
    rules.inactive.enabled &&
    rules.automationRuns.enabled &&
    rules.orchestrationWorkers.enabled
  )
}
