import { expect, it } from 'vitest'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import { WorkspaceCleanupRulesParam } from '../rpc-contract/workspace-cleanup/workspace-cleanup-policy-params'
import { getDefaultWorkspaceCleanupRules } from './workspace-cleanup-policy'
import {
  workspaceCleanupSettingsUpdateForHost,
  WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED
} from './workspace-cleanup-reviewed-settings'

it('preserves strict legacy saves but never downgrades a destructive reviewed write', () => {
  const legacyRules = WorkspaceCleanupRulesParam.omit({ botWorkspaces: true }).extend({
    inactive: WorkspaceCleanupRulesParam.shape.inactive.omit({ discardLocalChanges: true })
  })
  const legacySettings = SettingsUpdate.unwrap()
    .omit({
      expectedWorkspaceCleanupPolicy: true,
      workspaceCleanupKeepWorktreeIds: true
    })
    .extend({ workspaceCleanupPolicy: legacyRules.optional() })
  const rules = { ...getDefaultWorkspaceCleanupRules(), keepWhen: 'any-local-files' as const }
  const args = {
    rules,
    expected: rules,
    supportsBotWorkspaces: false,
    supportsDiscardLocalChanges: false,
    supportsReviewedSettings: false,
    requiresGuard: false
  }
  const safe = workspaceCleanupSettingsUpdateForHost(args)
  expect(legacySettings.parse(safe)).toEqual({
    workspaceCleanupPolicy: {
      merged: { enabled: false },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'archive' },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files'
    }
  })
  expect(() => workspaceCleanupSettingsUpdateForHost({ ...args, requiresGuard: true })).toThrow(
    WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED
  )
  expect(() =>
    workspaceCleanupSettingsUpdateForHost({ ...args, keepWorktreeIds: ['r::checkout'] })
  ).toThrow(WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED)
  const guarded = workspaceCleanupSettingsUpdateForHost({
    ...args,
    supportsReviewedSettings: true,
    requiresGuard: true
  })
  expect(guarded.expectedWorkspaceCleanupPolicy).toEqual(safe.workspaceCleanupPolicy)
  expect(SettingsUpdate.parse(guarded)).toEqual(guarded)
  expect(() => legacySettings.parse(guarded)).toThrow()
})
