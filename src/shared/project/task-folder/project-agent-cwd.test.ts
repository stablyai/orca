import { describe, expect, it } from 'vitest'
import {
  normalizeProjectAgentCwdRelativePath,
  resolveConfiguredProjectAgentCwd,
  resolveProjectAgentCwdMemberPaths,
  resolveTaskFolderAgentLaunchCwd
} from './project-agent-cwd'

describe('project-agent-cwd', () => {
  it('rejects absolute paths, traversal segments, .git, and empty values', () => {
    expect(normalizeProjectAgentCwdRelativePath(undefined)).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('.')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('./')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('/etc/passwd')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('\\server\\share')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('C:\\repo-a')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('../repo-a')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('repo-a/../../secret')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('repo-a/.git')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('repo-a\0b')).toBeNull()
    expect(normalizeProjectAgentCwdRelativePath('./services\\api/')).toBe('services/api')
  })

  it('resolves strictly inside POSIX and Windows task roots', () => {
    expect(
      resolveConfiguredProjectAgentCwd({
        taskFolderRoot: '/home/dev/workspaces/task-1',
        configuredAgentCwd: 'repo-a'
      })
    ).toBe('/home/dev/workspaces/task-1/repo-a')
    expect(
      resolveConfiguredProjectAgentCwd({
        taskFolderRoot: 'C:\\Users\\dev\\orca\\task-1',
        configuredAgentCwd: 'services/api'
      })
    ).toBe('C:\\Users\\dev\\orca\\task-1\\services\\api')
    expect(
      resolveConfiguredProjectAgentCwd({
        taskFolderRoot: '/home/dev/workspaces/task-1',
        configuredAgentCwd: '../escape'
      })
    ).toBeNull()
  })

  it('overrides only empty or default-root requests and preserves explicit custom cwds', () => {
    const taskFolderRoot = '/home/dev/workspaces/task-1'
    const worktreePath = '/home/dev/workspaces/task-1/repo-b'
    expect(
      resolveTaskFolderAgentLaunchCwd({
        taskFolderRoot,
        worktreePath,
        requestedCwd: undefined,
        configuredAgentCwd: 'repo-a'
      })
    ).toBe('/home/dev/workspaces/task-1/repo-a')
    expect(
      resolveTaskFolderAgentLaunchCwd({
        taskFolderRoot,
        worktreePath,
        requestedCwd: taskFolderRoot,
        configuredAgentCwd: 'repo-a'
      })
    ).toBe('/home/dev/workspaces/task-1/repo-a')
    expect(
      resolveTaskFolderAgentLaunchCwd({
        taskFolderRoot,
        worktreePath,
        requestedCwd: worktreePath,
        configuredAgentCwd: 'repo-a'
      })
    ).toBe('/home/dev/workspaces/task-1/repo-a')
    expect(
      resolveTaskFolderAgentLaunchCwd({
        taskFolderRoot,
        worktreePath,
        requestedCwd: '/home/dev/workspaces/task-1/repo-c',
        configuredAgentCwd: 'repo-a'
      })
    ).toBe('/home/dev/workspaces/task-1/repo-c')
    expect(
      resolveTaskFolderAgentLaunchCwd({
        taskFolderRoot,
        worktreePath,
        requestedCwd: '/home/dev/workspaces/task-1/repo-b',
        configuredAgentCwd: 'repo-b'
      })
    ).toBe('/home/dev/workspaces/task-1/repo-b')
  })

  it('prefers materialized relative paths and deduplicates colliding display names', () => {
    const paths = resolveProjectAgentCwdMemberPaths(
      [
        { id: 'm1', displayName: 'api' },
        { id: 'm2', displayName: 'api' },
        { id: 'm3', displayName: 'web' }
      ],
      [{ memberId: 'm3', relativePath: 'apps/web' }]
    )
    expect(paths.get('m1')).toBe('api')
    expect(paths.get('m2')).toBe('api-2')
    expect(paths.get('m3')).toBe('apps/web')
  })
})
