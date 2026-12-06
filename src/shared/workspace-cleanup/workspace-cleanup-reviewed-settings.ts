import type { WorkspaceCleanupRules, WorkspaceCleanupRulesInput } from './workspace-cleanup-policy'

export const WORKSPACE_CLEANUP_REVIEWED_SETTINGS_CAPABILITY =
  'workspace-cleanup.reviewed-settings.v1' as const
export const WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED = 'workspace_cleanup_review_unsupported'

/** Strict older hosts reject fields they do not advertise. */
export function serializeWorkspaceCleanupRulesForHost(
  rules: WorkspaceCleanupRules,
  supportsBotWorkspaces: boolean,
  supportsDiscardLocalChanges = false
): WorkspaceCleanupRulesInput {
  const { botWorkspaces, ...legacyRules } = rules
  const { discardLocalChanges: _discard, ...legacyInactive } = rules.inactive
  return {
    ...legacyRules,
    ...(supportsBotWorkspaces ? { botWorkspaces } : {}),
    inactive: supportsDiscardLocalChanges ? rules.inactive : legacyInactive
  }
}

export function workspaceCleanupSettingsUpdateForHost(args: {
  rules: WorkspaceCleanupRules
  expected?: WorkspaceCleanupRules
  keepWorktreeIds?: string[]
  requiresGuard: boolean
  supportsBotWorkspaces: boolean
  supportsDiscardLocalChanges: boolean
  supportsReviewedSettings: boolean
}): {
  workspaceCleanupPolicy: WorkspaceCleanupRulesInput
  expectedWorkspaceCleanupPolicy?: WorkspaceCleanupRulesInput
  workspaceCleanupKeepWorktreeIds?: string[]
} {
  if (
    !args.supportsReviewedSettings &&
    (args.requiresGuard || (args.keepWorktreeIds?.length ?? 0) > 0)
  ) {
    throw new Error(WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED)
  }
  const serialize = (rules: WorkspaceCleanupRules) =>
    serializeWorkspaceCleanupRulesForHost(
      rules,
      args.supportsBotWorkspaces,
      args.supportsDiscardLocalChanges
    )
  return {
    workspaceCleanupPolicy: serialize(args.rules),
    ...(args.supportsReviewedSettings && args.expected
      ? { expectedWorkspaceCleanupPolicy: serialize(args.expected) }
      : {}),
    ...(args.keepWorktreeIds?.length
      ? { workspaceCleanupKeepWorktreeIds: args.keepWorktreeIds }
      : {})
  }
}
