import { describe, expect, it } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeRepoWorkspaceCleanupPolicy,
  normalizeWorkspaceCleanupRules,
  readHostWorkspaceCleanupRules,
  serializeWorkspaceCleanupRulesForHost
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

describe('readHostWorkspaceCleanupRules and serializeWorkspaceCleanupRulesForHost', () => {
  it('fails closed on malformed policies and preserves 5-rule/6-rule wire compatibility', () => {
    const six = {
      ...getDefaultWorkspaceCleanupRules(),
      merged: { enabled: true },
      inactive: { enabled: true, afterDays: 14, action: 'archive' as const }
    }
    const malformed = [
      null,
      'bad',
      {},
      { ...six, merged: { enabled: 'yes' } },
      { ...six, unchanged: { enabled: false, afterDays: 0 } },
      { ...six, inactive: { enabled: false, afterDays: 30, action: 'x' } },
      { ...six, botWorkspaces: null },
      { ...six, keepWhen: 'unknown' },
      { ...six, otherRule: { enabled: true } },
      { ...six, botWorkspaces: { enabled: true, extra: true } },
      { ...six, merged: { enabled: false, protect: true } },
      { ...six, unchanged: { enabled: false, afterDays: 1, extra: true } },
      { ...six, inactive: { enabled: false, afterDays: 30, action: 'delete', extra: true } },
      { ...six, automationRuns: { enabled: false, extra: true } },
      { ...six, orchestrationWorkers: { enabled: false, extra: true } }
    ]
    expect(readHostWorkspaceCleanupRules(undefined)).toEqual({ supported: false })
    expect(readHostWorkspaceCleanupRules({})).toEqual({ supported: false })
    for (const workspaceCleanupPolicy of malformed) {
      expect(readHostWorkspaceCleanupRules({ workspaceCleanupPolicy })).toEqual({
        supported: false
      })
    }
    const withExtraSibling = { workspaceCleanupPolicy: six, machineName: 'ignored' }
    expect(readHostWorkspaceCleanupRules(withExtraSibling)).toEqual({
      supported: true,
      supportsBotWorkspaces: true,
      rules: six
    })
    expect(serializeWorkspaceCleanupRulesForHost(six, true)).toEqual(six)

    const { botWorkspaces: _omit, ...five } = six
    const parsed5 = readHostWorkspaceCleanupRules({ workspaceCleanupPolicy: five })
    expect(parsed5).toEqual({
      supported: true,
      supportsBotWorkspaces: false,
      rules: { ...six, botWorkspaces: { enabled: false } }
    })
    const wire5 = serializeWorkspaceCleanupRulesForHost(
      parsed5.supported ? parsed5.rules : six,
      false
    )
    expect(Object.hasOwn(wire5, 'botWorkspaces')).toBe(false)
    expect(wire5.inactive.action).toBe('archive')
  })
})
