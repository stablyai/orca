import { describe, expect, it } from 'vitest'
import { assignWindowClaims } from './window-claim-batch-mutations'
import { releaseWindowClaims } from './window-claim-mutations'
import { pruneRestoredWindowClaims } from './window-claim-restore'
import { projectIdentityOf } from './window-claims'
import { persisted, projClaim, wsClaim } from './window-ownership.test-fixture'

describe('project windows holding a whole project group', () => {
  it('hold several projects, outlive their primary, and restore while one project survives', () => {
    const [a, b, c] = [projClaim('repoA'), projClaim('repoB'), projClaim('repoC')]

    const opened = assignWindowClaims([], 'win-group', [a, b, c])
    expect(opened.windows).toEqual([{ windowKey: 'win-group', claims: [a, b, c] }])
    // A workspace claim still cannot join a project window.
    expect(assignWindowClaims(opened.windows, 'win-group', [wsClaim('repoA::/w1')]).windows).toBe(
      opened.windows
    )

    const released = releaseWindowClaims(opened.windows, 'win-group', a)
    expect(released.windowsToClose).toEqual([])
    expect(released.windows).toEqual([{ windowKey: 'win-group', claims: [b, c] }])

    const restored = pruneRestoredWindowClaims([persisted('win-group', 'project', [a, b, c])], {
      registeredProjects: new Set([projectIdentityOf('local', 'repoB')]),
      existingFolderWorkspaces: new Set()
    })
    expect(restored.prunedWindowKeys).toEqual([])
    expect(restored.windowClaims).toEqual([{ windowKey: 'win-group', claims: [b] }])
  })
})
