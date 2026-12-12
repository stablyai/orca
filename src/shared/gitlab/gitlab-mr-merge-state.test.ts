import { describe, expect, it } from 'vitest'
import { resolveGitLabMRMergeState, type GitLabMRMergeStateKind } from './gitlab-mr-merge-state'

function kindFor(mergeStateStatus: string): GitLabMRMergeStateKind {
  return resolveGitLabMRMergeState({
    state: 'open',
    status: 'success',
    mergeable: 'UNKNOWN',
    mergeStateStatus
  }).kind
}

describe('resolveGitLabMRMergeState', () => {
  it('maps newer GitLab detailed_merge_status values to their blocker', () => {
    const reasons = [
      'merge_request_blocked',
      'status_checks_must_pass',
      'commits_status',
      'merge_time',
      'security_policy_pipeline_check',
      'approvals_syncing'
    ]
    expect(reasons.map(kindFor)).toEqual([
      'blocked',
      'blocked',
      'blocked',
      'blocked',
      'checks_must_pass',
      'checking'
    ])
  })
})
