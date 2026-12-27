import { describe, expect, it } from 'vitest'
import { sanitizeClaudeAccountUpdate } from '#shared/agent-accounts/claude/claude-account-binding'
import {
  claudeAccountBindingForWorkspace,
  type ClaudeWorkspaceBindingLookup
} from './claude-workspace-account-binding'

const axion = { kind: 'managed', accountId: 'axion-1' } as const
const personal = { kind: 'managed', accountId: 'personal-1' } as const

const repos: Record<string, ReturnType<ClaudeWorkspaceBindingLookup['getRepo']>> = {
  'repo-own': { claudeAccount: personal, projectGroupId: 'child' },
  'repo-grouped': { projectGroupId: 'child' },
  'repo-loose': { projectGroupId: null },
  // Stored data can hold what the type forbids, such as a retired folder binding; it is rejected.
  'repo-bad': JSON.parse('{"claudeAccount":{"kind":"folder","configDir":"C:/x"}}')
}

function lookup(
  overrides: Partial<ClaudeWorkspaceBindingLookup> = {}
): ClaudeWorkspaceBindingLookup {
  return {
    getRepo: (id) => repos[id],
    getFolderWorkspace: (id) =>
      id === 'f1'
        ? { projectGroupId: 'child' }
        : id === 'f-own'
          ? { projectGroupId: 'child', claudeAccount: personal }
          : undefined,
    getProjectGroups: () => [
      { id: 'parent', parentGroupId: null, claudeAccount: axion },
      { id: 'child', parentGroupId: 'parent' }
    ],
    ...overrides
  }
}

describe('claudeAccountBindingForWorkspace', () => {
  it('prefers the project, then the nearest group, and never invents a binding', () => {
    expect(claudeAccountBindingForWorkspace('worktree:repo-own::C:/r', lookup())).toEqual(personal)
    expect(claudeAccountBindingForWorkspace('worktree:repo-grouped::C:/r', lookup())).toEqual(axion)
    expect(claudeAccountBindingForWorkspace('folder:f1', lookup())).toEqual(axion)
    expect(claudeAccountBindingForWorkspace('folder:f-own', lookup())).toEqual(personal)
    expect(claudeAccountBindingForWorkspace('worktree:repo-loose::C:/r', lookup())).toBeNull()
    // A malformed saved binding must not become an account selection.
    expect(claudeAccountBindingForWorkspace('worktree:repo-bad::C:/r', lookup())).toBeNull()
  })

  it('keeps a migrated folder binding on its worktree without overriding sibling projects', () => {
    const migratedWorktree = lookup({
      getWorktree: (id) =>
        id === 'repo-grouped::C:/folder' ? { claudeAccount: personal } : undefined
    })

    expect(
      claudeAccountBindingForWorkspace('worktree:repo-grouped::C:/folder', migratedWorktree)
    ).toEqual(personal)
    expect(
      claudeAccountBindingForWorkspace('worktree:repo-grouped::C:/other', migratedWorktree)
    ).toEqual(axion)
  })

  it('ignores a worktree binding owned by another execution host', () => {
    const foreignWorktree = lookup({
      getWorktree: () => ({ claudeAccount: personal, hostId: 'ssh:other' })
    })

    expect(
      claudeAccountBindingForWorkspace('worktree:repo-grouped::C:/r', foreignWorktree)
    ).toEqual(axion)
  })

  it('stops on a cyclic group chain', () => {
    const cyclic = lookup({
      getProjectGroups: () => [
        { id: 'child', parentGroupId: 'parent' },
        { id: 'parent', parentGroupId: 'child' }
      ]
    })
    expect(claudeAccountBindingForWorkspace('worktree:repo-grouped::C:/r', cyclic)).toBeNull()
  })
})

describe('sanitizeClaudeAccountUpdate', () => {
  it('clears only on null, never on a malformed or stripped value', () => {
    const cleared: Parameters<typeof sanitizeClaudeAccountUpdate>[0] = { claudeAccount: null }
    sanitizeClaudeAccountUpdate(cleared)
    expect(cleared).toEqual({ claudeAccount: null })
    // A value a transport stripped arrives as undefined; keeping the key would unbind the project.
    const stripped: Parameters<typeof sanitizeClaudeAccountUpdate>[0] = { claudeAccount: undefined }
    sanitizeClaudeAccountUpdate(stripped)
    expect('claudeAccount' in stripped).toBe(false)
    const malformed = JSON.parse('{"claudeAccount":{"kind":"managed","accountId":"../x"}}')
    sanitizeClaudeAccountUpdate(malformed)
    expect('claudeAccount' in malformed).toBe(false)
  })
})
