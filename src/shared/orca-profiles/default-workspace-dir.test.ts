import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceDir, getHistoricalDefaultWorkspaceDir } from './constants'
import { getDefaultCreateProjectParent } from '../../main/runtime/repositories/default-create-project-parent'
import { computeWorktreePath } from '../../main/ipc/worktrees/paths/worktree-logic'

describe('Kairo workspace defaults', () => {
  it('gives a fresh profile a Kairo-owned worktree root', () => {
    expect(getDefaultWorkspaceDir('/home/dev')).toBe('/home/dev/kairo/workspaces')
    expect(getDefaultWorkspaceDir('/home/dev/')).toBe('/home/dev/kairo/workspaces')
  })

  it('keeps an existing profile on its recorded Orca-era root', () => {
    const existingRoot = getHistoricalDefaultWorkspaceDir('/home/dev')
    expect(existingRoot).toBe('/home/dev/orca/workspaces')
    expect(
      computeWorktreePath('task', '/repos/app', {
        workspaceDir: existingRoot,
        nestWorkspaces: true
      })
    ).toBe(join(existingRoot, 'app', 'task'))
  })

  it('preserves an explicit directory override', () => {
    expect(
      getDefaultCreateProjectParent({
        workspaceDir: '/data/worktrees',
        hostSettingOverrides: {}
      })
    ).toBe('/data/worktrees')
    expect(
      computeWorktreePath('task', '/repos/app', {
        workspaceDir: '/data/worktrees',
        nestWorkspaces: false
      })
    ).toBe('/data/worktrees/task')
  })

  it('suggests the Kairo projects root when the worktree root was a stock default', () => {
    for (const workspaceDir of [
      getDefaultWorkspaceDir(homedir()),
      getHistoricalDefaultWorkspaceDir(homedir())
    ]) {
      expect(getDefaultCreateProjectParent({ workspaceDir, hostSettingOverrides: {} })).toBe(
        join(homedir(), 'kairo', 'projects')
      )
    }
  })
})
