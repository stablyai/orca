import { describe, expect, it } from 'vitest'
import {
  getPerforceCopyName,
  getPerforceCopySourcePaths,
  getPerforceCopyWorktreeId,
  isPerforceCopyPath,
  isPerforceCopyRowForRepo,
  isPerforceCopyWorktreeIdForRepo
} from './perforce-copy-worktree'

const REPO = { id: 'repo-1', path: 'D:\\ws' }

describe('Perforce copy worktree ids', () => {
  it('recognizes a copy folder beside the workspace, and its subfolders', () => {
    expect(isPerforceCopyPath('D:\\ws.wt\\copy-1')).toBe(true)
    expect(isPerforceCopyPath('D:\\ws.wt\\copy-1\\Game')).toBe(true)
    expect(isPerforceCopyPath('/home/me/ws.wt/copy-1/')).toBe(true)
    expect(isPerforceCopyPath('D:\\ws')).toBe(false)
    expect(isPerforceCopyPath('D:\\ws.wt\\name with spaces')).toBe(false)
  })

  it('matches only copies of the same folder project', () => {
    const id = getPerforceCopyWorktreeId(REPO, 'D:\\ws.wt\\copy-1')
    expect(id).toBe('repo-1::D:\\ws.wt\\copy-1')
    expect(isPerforceCopyWorktreeIdForRepo(REPO, id)).toBe(true)
    expect(isPerforceCopyWorktreeIdForRepo({ ...REPO, id: 'repo-2' }, id)).toBe(false)
    expect(isPerforceCopyWorktreeIdForRepo(REPO, 'repo-1::D:\\ws')).toBe(false)
    expect(
      isPerforceCopyWorktreeIdForRepo(
        REPO,
        'repo-1::D:\\ws::workspace:0b6f1b7e-6a43-4f43-9b51-3f7c2a5a1e10'
      )
    ).toBe(false)
  })

  it('matches only copies that mirror the project or its client root', () => {
    const game = { id: 'repo-1', path: 'D:\\WS\\Game' }
    expect(isPerforceCopyWorktreeIdForRepo(game, 'repo-1::D:\\ws.wt\\copy-1\\Game')).toBe(true)
    expect(isPerforceCopyWorktreeIdForRepo(game, 'repo-1::D:\\ws.wt\\copy-1')).toBe(true)
    expect(isPerforceCopyWorktreeIdForRepo(game, 'repo-1::D:\\elsewhere\\x.wt\\abc')).toBe(false)
    expect(isPerforceCopyWorktreeIdForRepo(game, 'repo-1::D:\\ws.wt\\copy-1\\Other')).toBe(false)
  })

  it("leaves another host's copy row under the same id to that host", () => {
    const id = getPerforceCopyWorktreeId(REPO, 'D:\\ws.wt\\copy-1')
    expect(isPerforceCopyRowForRepo(REPO, id, undefined)).toBe(true)
    expect(isPerforceCopyRowForRepo(REPO, id, { hostId: 'local' })).toBe(true)
    expect(isPerforceCopyRowForRepo(REPO, id, { hostId: 'ssh:build-box' })).toBe(false)
    const remote = { ...REPO, connectionId: 'build-box' }
    expect(isPerforceCopyRowForRepo(remote, id, { hostId: 'ssh:build-box' })).toBe(true)
  })

  it('reads the copy name from the copy path', () => {
    expect(getPerforceCopyName('D:\\ws.wt\\copy-1\\Game', 'D:\\ws\\Game')).toBe('copy-1')
    expect(getPerforceCopyName('D:\\ws', 'D:\\ws')).toBeNull()
  })

  it('maps a copy path back to the folder it mirrors', () => {
    expect(getPerforceCopySourcePaths('D:\\ws.wt\\copy-1')).toEqual(['D:\\ws'])
    expect(getPerforceCopySourcePaths('D:\\ws.wt\\copy-1\\Game\\')).toEqual(['D:\\ws\\Game'])
    expect(getPerforceCopySourcePaths('/home/me/ws.wt/copy-1/Game')).toEqual(['/home/me/ws/Game'])
    expect(getPerforceCopySourcePaths('D:\\ws\\Game')).toEqual([])
  })

  it('finds the copy beside the project when a folder above it also ends in .wt', () => {
    const copy = '/work/cache.wt/team/project.wt/one'
    expect(getPerforceCopyName(copy, '/work/cache.wt/team/project')).toBe('one')
    expect(getPerforceCopySourcePaths(copy)).toContain('/work/cache.wt/team/project')
  })
})
