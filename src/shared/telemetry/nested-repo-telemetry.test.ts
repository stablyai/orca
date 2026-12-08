import { describe, expect, it } from 'vitest'
import type { NestedRepoScanResult } from '../project/groups/project-group-types'
import { buildNestedRepoScanTelemetry } from './nested-repo-telemetry'

function makeScan(overrides: Partial<NestedRepoScanResult> = {}): NestedRepoScanResult {
  return {
    selectedPath: '/workspace/root',
    selectedPathKind: 'git_repo',
    repos: [],
    truncated: false,
    timedOut: false,
    stopped: false,
    durationMs: 12,
    maxDepth: 3,
    maxRepos: 100,
    timeoutMs: 15_000,
    ...overrides
  }
}

describe('buildNestedRepoScanTelemetry', () => {
  it('reports review_shown with selected_path_kind git_repo when a git root has nested repos', () => {
    const telemetry = buildNestedRepoScanTelemetry({
      attemptId: 'attempt-1',
      surface: 'sidebar',
      runtimeKind: 'local',
      scan: makeScan({
        selectedPathKind: 'git_repo',
        repos: [{ path: '/workspace/root/tools', displayName: 'tools', depth: 1 }]
      })
    })

    expect(telemetry.result).toBe('review_shown')
    expect(telemetry.selected_path_kind).toBe('git_repo')
    expect(telemetry.found_count).toBe(1)
    expect(telemetry.found_count_bucket).toBe('1')
  })

  it('reports git_repo when a git root has zero nested repos', () => {
    const telemetry = buildNestedRepoScanTelemetry({
      attemptId: 'attempt-2',
      surface: 'sidebar',
      runtimeKind: 'local',
      scan: makeScan({
        selectedPathKind: 'git_repo',
        repos: []
      })
    })

    expect(telemetry.result).toBe('git_repo')
    expect(telemetry.selected_path_kind).toBe('git_repo')
    expect(telemetry.found_count).toBe(0)
  })

  it('preserves non_git_folder and scan_failed outcomes', () => {
    expect(
      buildNestedRepoScanTelemetry({
        attemptId: 'attempt-3',
        surface: 'sidebar',
        runtimeKind: 'local',
        scan: makeScan({ selectedPathKind: 'non_git_folder', repos: [] })
      }).result
    ).toBe('no_nested_repos')

    expect(
      buildNestedRepoScanTelemetry({
        attemptId: 'attempt-4',
        surface: 'sidebar',
        runtimeKind: 'local',
        scan: null
      }).result
    ).toBe('scan_failed')
  })

  it('never reports review_shown when reviewShown is false in batch mode', () => {
    const gitBatch = buildNestedRepoScanTelemetry({
      attemptId: 'attempt-5',
      surface: 'sidebar',
      runtimeKind: 'local',
      scan: makeScan({
        selectedPathKind: 'git_repo',
        repos: [{ path: '/workspace/root/tools', displayName: 'tools', depth: 1 }]
      }),
      reviewShown: false
    })
    expect(gitBatch.result).toBe('git_repo')
    expect(gitBatch.selected_path_kind).toBe('git_repo')
    expect(gitBatch.found_count).toBe(1)

    const folderBatch = buildNestedRepoScanTelemetry({
      attemptId: 'attempt-6',
      surface: 'sidebar',
      runtimeKind: 'local',
      scan: makeScan({
        selectedPathKind: 'non_git_folder',
        repos: [{ path: '/workspace/folder/app', displayName: 'app', depth: 1 }]
      }),
      reviewShown: false
    })
    expect(folderBatch.result).toBe('no_nested_repos')
    expect(folderBatch.selected_path_kind).toBe('non_git_folder')
    expect(folderBatch.found_count).toBe(1)
  })
})
