import { describe, expect, it } from 'vitest'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluationInput
} from './workspace-cleanup-evaluation'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  type ResolvedWorkspaceCleanupPolicy
} from './workspace-cleanup-policy'
import type { WorkspaceCleanupBlocker } from './workspace-cleanup'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 3)
const policy: ResolvedWorkspaceCleanupPolicy = {
  source: 'global',
  inactiveActionSupported: false,
  rules: {
    ...getDefaultWorkspaceCleanupRules(),
    merged: { enabled: true },
    inactive: { enabled: true, afterDays: 14, action: 'delete', discardLocalChanges: true },
    keepWhen: 'uncommitted'
  }
}
const abandoned: WorkspaceCleanupEvaluationInput = {
  reasons: ['inactive'],
  blockers: ['dirty-files', 'unpushed-commits'],
  lastActivityAt: NOW - 45 * DAY,
  git: {
    clean: false,
    checkedAt: NOW,
    upstreamAhead: 2,
    upstreamBehind: 0,
    localChangesLastActivityAt: 0,
    localBranch: { ref: 'refs/heads/abandoned', head: 'a'.repeat(40) }
  }
}

describe('explicit abandoned-local-work permission', () => {
  it('relaxes only local work holds after the inactivity threshold and never bypasses hard holds', () => {
    expect(evaluateWorkspaceCleanup(abandoned, policy, NOW)).toEqual({
      action: 'delete',
      reason: 'inactive',
      discardLocalChanges: true
    })
    const hardHolds: readonly WorkspaceCleanupBlocker[] = [
      'main-worktree',
      'folder-repo',
      'pinned',
      'active-workspace',
      'live-agent',
      'bot-work-active',
      'bot-workspace-shared',
      'bot-storage-unverified',
      'open-pr',
      'running-terminal',
      'terminal-liveness-unknown',
      'dirty-editor-buffer',
      'unknown-base',
      'git-status-error',
      'ssh-disconnected'
    ]
    for (const hold of hardHolds) {
      expect(
        evaluateWorkspaceCleanup(
          { ...abandoned, blockers: [...abandoned.blockers, hold] },
          policy,
          NOW
        ).action,
        hold
      ).toBe('keep')
    }
    expect(
      evaluateWorkspaceCleanup(
        {
          ...abandoned,
          reasons: ['merged'],
          lastActivityAt: NOW - DAY
        },
        policy,
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'uncommitted-changes', reason: 'merged' })
    expect(evaluateWorkspaceCleanup({ ...abandoned, lastActivityAt: 0 }, policy, NOW)).toEqual({
      action: 'keep',
      cause: 'activity-unknown'
    })
    expect(
      evaluateWorkspaceCleanup(
        {
          ...abandoned,
          git: { ...abandoned.git, localBranch: undefined }
        },
        policy,
        NOW
      ).action
    ).toBe('keep')
    expect(
      evaluateWorkspaceCleanup(
        {
          ...abandoned,
          git: { ...abandoned.git, localBranch: undefined, detachedHead: 'a'.repeat(40) }
        },
        policy,
        NOW
      )
    ).toEqual({ action: 'delete', reason: 'inactive', discardLocalChanges: true })
    expect(
      evaluateWorkspaceCleanup(
        {
          ...abandoned,
          git: { ...abandoned.git, checkedAt: null }
        },
        policy,
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'git-unknown', reason: 'inactive' })
    expect(
      evaluateWorkspaceCleanup(
        {
          ...abandoned,
          blockers: [...abandoned.blockers, 'ignored-files']
        },
        { ...policy, rules: { ...policy.rules, keepWhen: 'any-local-files' } },
        NOW
      )
    ).toEqual({ action: 'keep', cause: 'ignored-files', reason: 'inactive' })
    expect(
      evaluateWorkspaceCleanup(
        abandoned,
        {
          ...policy,
          rules: {
            ...policy.rules,
            inactive: { ...policy.rules.inactive, discardLocalChanges: false }
          }
        },
        NOW
      ).action
    ).toBe('keep')
  })

  it('preserves the host choice when an older client omits it, while accepting an explicit opt-out', () => {
    const incoming = getDefaultWorkspaceCleanupRules()
    delete incoming.inactive.discardLocalChanges
    expect(
      mergeWorkspaceCleanupRulesInput(policy.rules, incoming).inactive.discardLocalChanges
    ).toBe(true)
    expect(
      mergeWorkspaceCleanupRulesInput(policy.rules, {
        ...incoming,
        inactive: { ...incoming.inactive, discardLocalChanges: false }
      }).inactive.discardLocalChanges
    ).toBe(false)
    expect(getDefaultWorkspaceCleanupRules().inactive.discardLocalChanges).toBe(false)
  })
})
