import { expect, test } from 'vitest'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluationInput
} from './workspace-cleanup-evaluation'
import {
  getDefaultWorkspaceCleanupRules,
  resolveWorkspaceCleanupPolicy,
  type WorkspaceCleanupInactiveAction
} from './workspace-cleanup-policy'

const dayMs = 86_400_000
const now = 50 * dayMs
const localBranch = { ref: 'refs/heads/abandoned-experiment', head: 'a'.repeat(40) }
const input: WorkspaceCleanupEvaluationInput = {
  reasons: ['unchanged'],
  blockers: ['unpushed-commits'],
  lastActivityAt: now - 10 * dayMs,
  git: {
    clean: true,
    checkedAt: now,
    upstreamAhead: 1,
    upstreamBehind: 0,
    atRiskLocalFiles: { count: 0, samplePaths: [], complete: true },
    localBranch
  }
}

function evaluate(
  evidence: WorkspaceCleanupEvaluationInput,
  action: WorkspaceCleanupInactiveAction = 'archive-local-branch'
) {
  const policy = resolveWorkspaceCleanupPolicy(
    {
      workspaceCleanupPolicy: {
        ...getDefaultWorkspaceCleanupRules(),
        unchanged: { enabled: true, afterDays: 1 },
        inactive: { enabled: true, afterDays: 7, action }
      }
    },
    null
  )
  return evaluateWorkspaceCleanup(evidence, policy, now)
}

test('archives an idle worktree with local commits even if another deletion rule matches', () => {
  expect(evaluate(input)).toEqual({ action: 'archive', reason: 'inactive', localBranch })
  expect(evaluate(input, 'delete')).toEqual({
    action: 'keep',
    cause: 'unpushed-commits',
    reason: 'unchanged'
  })
  expect(evaluate({ ...input, lastActivityAt: now - 3 * dayMs })).toEqual({
    action: 'keep',
    cause: 'unpushed-commits',
    reason: 'unchanged'
  })
})

test('keeps busy or dirty checkouts and protects detached or unverified checkouts', () => {
  for (const [blocker, cause] of [
    ['running-terminal', 'terminal-running'],
    ['dirty-editor-buffer', 'unsaved-editor-changes'],
    ['dirty-files', 'uncommitted-changes'],
    ['ignored-files', 'ignored-files'],
    ['unknown-base', 'git-unknown']
  ] as const) {
    expect(evaluate({ ...input, blockers: [...input.blockers, blocker] })).toMatchObject({
      action: 'keep',
      cause
    })
  }
  expect(evaluate({ ...input, git: { ...input.git, localBranch: undefined } })).toMatchObject({
    action: 'keep',
    cause: 'git-unknown'
  })
  expect(
    evaluate({
      ...input,
      git: {
        ...input.git,
        atRiskLocalFiles: { count: 0, samplePaths: [], complete: false }
      }
    })
  ).toMatchObject({ action: 'keep', cause: 'ignored-files' })
})
