import { describe, expect, it } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  normalizeRepoWorkspaceCleanupPolicy,
  normalizeWorkspaceCleanupRules,
  readHostWorkspaceCleanupRules,
  serializeWorkspaceCleanupRulesForHost
} from './workspace-cleanup-policy'

describe('readHostWorkspaceCleanupRules and serializeWorkspaceCleanupRulesForHost', () => {
  it('preserves explicit botWorkspaces opt-out across normalization and 5-rule paired-client writes', () => {
    const optedOut = normalizeWorkspaceCleanupRules({ botWorkspaces: { enabled: false } })
    expect(optedOut.botWorkspaces.enabled).toBe(false)
    const legacyWrite = {
      merged: { enabled: true },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'archive' as const },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files' as const
    }
    const expectedLegacyRules = {
      ...legacyWrite,
      inactive: { enabled: false, afterDays: 30, action: 'delete' as const },
      botWorkspaces: { enabled: false }
    }
    const expectedRepo = { mode: 'custom' as const, rules: expectedLegacyRules }
    expect(mergeWorkspaceCleanupRulesInput(optedOut, legacyWrite)).toEqual(expectedLegacyRules)
    const custom = { mode: 'custom', rules: legacyWrite }
    expect(
      normalizeRepoWorkspaceCleanupPolicy(custom, { mode: 'custom', rules: optedOut })
    ).toEqual(expectedRepo)
    expect(normalizeRepoWorkspaceCleanupPolicy(custom, undefined, optedOut)).toEqual(expectedRepo)
    expect(
      normalizeRepoWorkspaceCleanupPolicy(
        custom,
        { mode: 'off' },
        getDefaultWorkspaceCleanupRules()
      )
    ).toEqual(expectedRepo)
  })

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
