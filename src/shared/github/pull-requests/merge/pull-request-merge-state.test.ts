import { expect, it } from 'vitest'
import { resolveGitHubPRMergeState } from './pull-request-merge-state'

const mergeablePR = {
  state: 'open',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  checksStatus: 'success'
} as const

it('blocks merge and merge-queue entry for a viewer GitHub reports as read-only', () => {
  expect(
    resolveGitHubPRMergeState({ ...mergeablePR, mergeQueueRequired: true, viewerCanMerge: false })
  ).toEqual({
    kind: 'merge_queue',
    directMergeAvailable: false,
    autoMergeAction: null,
    viewerMergeDenied: true
  })
  expect(resolveGitHubPRMergeState({ ...mergeablePR, viewerCanMerge: false })).toMatchObject({
    directMergeAvailable: false,
    viewerMergeDenied: true
  })
})

it('keeps disabling an existing auto-merge available to a read-only viewer', () => {
  expect(
    resolveGitHubPRMergeState({ ...mergeablePR, autoMergeEnabled: true, viewerCanMerge: false })
  ).toMatchObject({ directMergeAvailable: false, autoMergeAction: 'disable_auto_merge' })
})

it('leaves merge available when the viewer permission is unknown', () => {
  expect(resolveGitHubPRMergeState({ ...mergeablePR, viewerCanMerge: null })).toMatchObject({
    directMergeAvailable: true,
    viewerMergeDenied: false
  })
})

it('never yields a direct-merge kind for explicit UNKNOWN mergeability even with passing checks', () => {
  const unknownCases = [
    { state: 'open' as const, mergeable: 'UNKNOWN' as const, mergeStateStatus: 'UNKNOWN' },
    { state: 'open' as const, mergeable: 'UNKNOWN' as const, mergeStateStatus: null },
    { state: 'open' as const, mergeable: 'UNKNOWN' as const },
    { state: 'open' as const, mergeStateStatus: 'UNKNOWN' }
  ]
  for (const base of unknownCases) {
    for (const checksStatus of ['success', 'pending', 'failure', 'neutral'] as const) {
      expect(resolveGitHubPRMergeState({ ...base, checksStatus })).toMatchObject({
        kind: 'checking',
        directMergeAvailable: false
      })
    }
  }
  // Callers that omit mergeability metadata altogether keep the checks-passed fallback.
  expect(resolveGitHubPRMergeState({ state: 'open', checksStatus: 'success' })).toMatchObject({
    kind: 'checks_passed',
    directMergeAvailable: true
  })
})
