import { describe, expect, it } from 'vitest'
import { buildKnownOrcaWorkspaceLayouts, classifyWorktreeOwnership } from './ownership'

const repo = { path: '/code/app', connectionId: null }
const nested = { nestWorkspaces: true, workspaceDirHistory: [] }

describe('buildKnownOrcaWorkspaceLayouts nesting', () => {
  it('keeps an absolute workspace folder nested', () => {
    expect(
      buildKnownOrcaWorkspaceLayouts({ ...nested, workspaceDir: '/orca/workspaces' }, repo)
    ).toEqual([{ path: '/orca/workspaces', nestWorkspaces: true }])
  })

  it('treats a repo-relative workspace folder as flat and keeps the nested root for older worktrees', () => {
    expect(buildKnownOrcaWorkspaceLayouts({ ...nested, workspaceDir: '.wt' }, repo)).toEqual([
      { path: '/code/app/.wt', nestWorkspaces: false },
      { path: '/code/app/.wt', nestWorkspaces: true }
    ])
  })

  it('treats a repo-relative per-repo base as flat and keeps the nested root for older worktrees', () => {
    const layouts = buildKnownOrcaWorkspaceLayouts(
      { ...nested, workspaceDir: '/orca/workspaces' },
      { ...repo, worktreeBasePath: '.wt' }
    )
    expect(layouts).toContainEqual({ path: '/code/app/.wt', nestWorkspaces: false })
    expect(layouts).toContainEqual({ path: '/code/app/.wt', nestWorkspaces: true })
  })

  it('adds no nested root when Folder per project is off', () => {
    expect(
      buildKnownOrcaWorkspaceLayouts(
        { ...nested, nestWorkspaces: false, workspaceDir: '.wt' },
        repo
      )
    ).toEqual([{ path: '/code/app/.wt', nestWorkspaces: false }])
  })

  it('keeps nested history layouts for worktrees created before the base was repo-relative', () => {
    const layouts = buildKnownOrcaWorkspaceLayouts(
      {
        ...nested,
        workspaceDir: '.wt',
        workspaceDirHistory: [{ path: '.wt', nestWorkspaces: true }]
      },
      repo
    )
    expect(layouts).toContainEqual({ path: '/code/app/.wt', nestWorkspaces: true })
  })

  it('classifies an unmanaged worktree under a repo-relative folder like one under a flat root', () => {
    const settings = { ...nested, workspaceDir: '.wt' }
    const ownership = classifyWorktreeOwnership({
      repo,
      worktree: { path: '/code/app/.wt/fix', isMainWorktree: false },
      settings,
      knownOrcaLayouts: buildKnownOrcaWorkspaceLayouts(settings, repo)
    })
    expect(ownership).toBe('unknown-legacy')
  })
})
