import { describe, expect, it } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeRepoWorkspaceCleanupPolicy,
  normalizeWorkspaceCleanupRules
} from './workspace-cleanup-policy'

describe('workspace cleanup policy defaults and normalization', () => {
  it('defaults keepWhen to uncommitted and inactive.action to delete while keeping general rules off', () => {
    expect(getDefaultWorkspaceCleanupRules()).toEqual({
      botWorkspaces: { enabled: true },
      merged: { enabled: false },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'uncommitted'
    })
  })

  it('normalizes missing or partial policies to the new defaults while preserving explicit any-local-files', () => {
    expect(normalizeWorkspaceCleanupRules(undefined)).toEqual(getDefaultWorkspaceCleanupRules())
    expect(normalizeWorkspaceCleanupRules({ merged: { enabled: true } })).toMatchObject({
      merged: { enabled: true },
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'uncommitted'
    })
    expect(normalizeWorkspaceCleanupRules({ keepWhen: 'any-local-files' }).keepWhen).toBe(
      'any-local-files'
    )
  })

  it('normalizes saved inactive archive action to delete while preserving enabled and afterDays', () => {
    expect(
      normalizeWorkspaceCleanupRules({
        inactive: { enabled: true, afterDays: 14, action: 'archive' }
      }).inactive
    ).toEqual({ enabled: true, afterDays: 14, action: 'delete' })

    expect(
      normalizeRepoWorkspaceCleanupPolicy({
        mode: 'custom',
        rules: {
          inactive: { enabled: true, afterDays: 7, action: 'archive' },
          keepWhen: 'any-local-files'
        }
      })
    ).toEqual({
      mode: 'custom',
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        inactive: { enabled: true, afterDays: 7, action: 'delete' },
        keepWhen: 'any-local-files'
      }
    })
  })
})
