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
