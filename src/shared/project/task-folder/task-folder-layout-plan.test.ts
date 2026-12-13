import { describe, expect, it } from 'vitest'
import { planTaskFolderLayout } from './task-folder-layout-plan'

describe('planTaskFolderLayout', () => {
  it('returns null for single-repo projects to preserve the single-worktree fast path', () => {
    const plan = planTaskFolderLayout({
      taskRootPath: '/home/dev/orca/workspaces/app/feat-x',
      members: [
        { memberId: 'm1', displayName: 'app', kind: 'git', sourcePath: '/home/dev/code/app' }
      ],
      pathFlavor: 'posix'
    })
    expect(plan).toBeNull()
  })

  it('mirrors deepest common ancestor relative paths for sibling repos', () => {
    const plan = planTaskFolderLayout({
      taskRootPath: '/home/dev/orca/workspaces/acme/feat-auth',
      members: [
        {
          memberId: 'm1',
          displayName: 'api',
          kind: 'git',
          sourcePath: '/home/dev/code/acme/services/api'
        },
        {
          memberId: 'm2',
          displayName: 'web',
          kind: 'git',
          sourcePath: '/home/dev/code/acme/apps/web'
        }
      ],
      pathFlavor: 'posix'
    })

    expect(plan?.anchorPath).toBe('/home/dev/code/acme')
    expect(plan?.members.map((m) => [m.relativePath, m.checkoutPath])).toEqual([
      ['services/api', '/home/dev/orca/workspaces/acme/feat-auth/services/api'],
      ['apps/web', '/home/dev/orca/workspaces/acme/feat-auth/apps/web']
    ])
  })

  it('falls back to flat unique mount paths across Windows drives or colliding names', () => {
    const plan = planTaskFolderLayout({
      taskRootPath: 'C:\\orca\\workspaces\\acme\\feat-auth',
      members: [
        { memberId: 'm1', displayName: 'app', kind: 'git', sourcePath: 'C:\\work\\app' },
        { memberId: 'm2', displayName: 'app', kind: 'git', sourcePath: 'D:\\other\\app' }
      ],
      pathFlavor: 'win32'
    })

    expect(plan?.anchorPath).toBeNull()
    expect(plan?.members.map((m) => [m.relativePath, m.checkoutPath])).toEqual([
      ['app', 'C:\\orca\\workspaces\\acme\\feat-auth\\app'],
      ['app-2', 'C:\\orca\\workspaces\\acme\\feat-auth\\app-2']
    ])
  })

  it('falls back to flat mounting when one member is nested inside another', () => {
    const plan = planTaskFolderLayout({
      taskRootPath: '/tmp/tf/feat',
      members: [
        { memberId: 'm1', displayName: 'root-repo', kind: 'git', sourcePath: '/code/mono' },
        { memberId: 'm2', displayName: 'sub-repo', kind: 'git', sourcePath: '/code/mono/sub' }
      ],
      pathFlavor: 'posix'
    })

    expect(plan?.anchorPath).toBeNull()
    expect(plan?.members.map((m) => m.relativePath)).toEqual(['root-repo', 'sub-repo'])
  })

  it('keeps a literal backslash in POSIX repo folders when mirroring the common ancestor', () => {
    const plan = planTaskFolderLayout({
      taskRootPath: '/tmp/tf/feat',
      members: [
        {
          memberId: 'm1',
          displayName: 'api',
          kind: 'git',
          sourcePath: '/code/acme/odd\\dir/services/api'
        },
        {
          memberId: 'm2',
          displayName: 'web',
          kind: 'git',
          sourcePath: '/code/acme/odd\\dir/apps/web'
        }
      ],
      pathFlavor: 'posix'
    })

    expect(plan?.anchorPath).toBe('/code/acme/odd\\dir')
    expect(plan?.members.map((m) => [m.relativePath, m.checkoutPath])).toEqual([
      ['services/api', '/tmp/tf/feat/services/api'],
      ['apps/web', '/tmp/tf/feat/apps/web']
    ])
  })

  it('still folds backslashes into separators for Windows relative paths', () => {
    const plan = planTaskFolderLayout({
      taskRootPath: 'C:\\tf\\feat',
      members: [
        {
          memberId: 'm1',
          displayName: 'api',
          kind: 'git',
          sourcePath: 'C:\\work\\api',
          relativePath: 'svc\\api'
        },
        {
          memberId: 'm2',
          displayName: 'web',
          kind: 'git',
          sourcePath: 'C:\\work\\web',
          relativePath: 'app\\web'
        }
      ],
      pathFlavor: 'win32'
    })

    expect(plan?.members.map((m) => [m.relativePath, m.checkoutPath])).toEqual([
      ['svc/api', 'C:\\tf\\feat\\svc\\api'],
      ['app/web', 'C:\\tf\\feat\\app\\web']
    ])
  })
})
