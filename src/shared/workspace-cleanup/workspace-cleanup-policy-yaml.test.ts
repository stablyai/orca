import { describe, expect, it } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  resolveWorkspaceCleanupPolicy,
  UNREADABLE_ORCA_YAML_CLEANUP
} from './workspace-cleanup-policy'

describe('resolveWorkspaceCleanupPolicy with orca.yaml cleanup config', () => {
  it('applies orca.yaml cleanup rules over global defaults when repo has no user override', () => {
    const resolved = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() },
      { workspaceCleanupPolicy: undefined },
      {
        rules: {
          merged: { enabled: true },
          unchanged: { enabled: true, afterDays: 5 },
          keepWhen: 'uncommitted'
        }
      }
    )

    expect(resolved.source).toBe('project-custom')
    expect(resolved.rules.merged.enabled).toBe(true)
    expect(resolved.rules.unchanged).toEqual({ enabled: true, afterDays: 5 })
    expect(resolved.rules.keepWhen).toBe('uncommitted')
  })

  it('lets an explicit per-project user override win over orca.yaml cleanup rules', () => {
    const resolved = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() },
      { workspaceCleanupPolicy: { mode: 'off' } },
      {
        rules: {
          merged: { enabled: true },
          inactive: { enabled: true, afterDays: 14, action: 'delete' }
        }
      }
    )

    expect(resolved.source).toBe('project-off')
    expect(resolved.rules.merged.enabled).toBe(false)
    expect(resolved.rules.inactive.enabled).toBe(false)
  })

  it('stays on global defaults when orca.yaml only defines regenerable paths', () => {
    const defaults = getDefaultWorkspaceCleanupRules()
    const resolved = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: defaults },
      undefined,
      { regenerable: ['.custom-cache'] }
    )

    expect(resolved.source).toBe('global')
    expect(resolved.rules).toEqual(defaults)
  })

  it('fails closed when orca.yaml is unreadable or invalid so global rules never override a project', () => {
    const defaults = getDefaultWorkspaceCleanupRules()
    const resolved = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: { ...defaults, merged: { enabled: true } } },
      undefined,
      UNREADABLE_ORCA_YAML_CLEANUP
    )

    expect(resolved.source).toBe('project-off')
    expect(resolved.rules.merged.enabled).toBe(false)
    expect(resolved.rules.botWorkspaces.enabled).toBe(false)
  })
})
