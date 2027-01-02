import { describe, expect, it } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  readHostWorkspaceCleanupRules,
  serializeWorkspaceCleanupRulesForHost
} from './workspace-cleanup-policy'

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
      { ...six, orchestrationWorkers: { enabled: false, extra: true } },
      { ...six, includeHiddenExternalWorktrees: 'yes' }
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
      supportsHiddenExternalWorktrees: true,
      rules: six
    })
    expect(serializeWorkspaceCleanupRulesForHost(six, true)).toEqual(six)

    const { includeHiddenExternalWorktrees: _omitHidden, ...sixWithoutHidden } = six
    expect(readHostWorkspaceCleanupRules({ workspaceCleanupPolicy: sixWithoutHidden })).toEqual({
      supported: true,
      supportsBotWorkspaces: true,
      supportsHiddenExternalWorktrees: false,
      rules: six
    })
    expect(
      Object.hasOwn(
        serializeWorkspaceCleanupRulesForHost(six, true, false),
        'includeHiddenExternalWorktrees'
      )
    ).toBe(false)

    const { botWorkspaces: _omit, ...five } = sixWithoutHidden
    const parsed5 = readHostWorkspaceCleanupRules({ workspaceCleanupPolicy: five })
    expect(parsed5).toEqual({
      supported: true,
      supportsBotWorkspaces: false,
      supportsHiddenExternalWorktrees: false,
      rules: { ...six, botWorkspaces: { enabled: false } }
    })
    const wire5 = serializeWorkspaceCleanupRulesForHost(
      parsed5.supported ? parsed5.rules : six,
      false
    )
    expect(Object.hasOwn(wire5, 'botWorkspaces')).toBe(false)
    expect(Object.hasOwn(wire5, 'includeHiddenExternalWorktrees')).toBe(false)
    expect(wire5.inactive.action).toBe('archive')
  })
})
