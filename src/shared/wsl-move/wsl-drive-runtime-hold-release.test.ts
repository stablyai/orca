import { describe, expect, it } from 'vitest'
import type { LocalWindowsRuntimePreference } from '../execution-host/project-runtime-preference'
import { accountHoldReleaseReady, releaseAccountHold } from './wsl-drive-runtime-global-switch'

function project(id: string, preference?: LocalWindowsRuntimePreference) {
  return {
    id,
    displayName: id,
    sourceRepoIds: [`${id}-repo`],
    localWindowsRuntimePreference: preference
  }
}

function repo(id: string, path: string) {
  return { id: `${id}-repo`, path, connectionId: null }
}

describe('accountHoldReleaseReady', () => {
  const inferred = [project('u'), project('w', { kind: 'windows-host' })]
  const repos = [repo('u', 'C:\\src\\u'), repo('w', 'C:\\src\\w')]
  const loaded = { 'u-repo': ['\\\\wsl.localhost\\Debian\\home\\me\\wt'] }
  const ready = (input: Partial<Parameters<typeof accountHoldReleaseReady>[0]>) =>
    accountHoldReleaseReady({
      sessionReady: true,
      projects: inferred,
      repos,
      worktreePathsByRepo: loaded,
      ...input
    })

  it('waits for startup, so an empty or half-loaded project list never releases the hold', () => {
    expect(ready({ sessionReady: false, projects: [], repos: [] })).toBe(false)
    expect(ready({ repos: [repos[1]] })).toBe(false)
  })

  it('waits for the workspaces of a project with no saved runtime, which may infer WSL', () => {
    expect(ready({ worktreePathsByRepo: {} })).toBe(false)
    const settings = {
      localWindowsRuntimeDefault: { kind: 'windows-host' as const },
      wslDriveRuntimeAsk: { accountHold: { distro: 'Ubuntu', previousWslDistro: null } }
    }
    expect(
      releaseAccountHold({ projects: inferred, repos, settings, worktreePathsByRepo: loaded })
    ).toBeNull()
  })

  it('lets the release run once everything is loaded and no project runs in WSL', () => {
    const done = { 'u-repo': [] }
    expect(ready({ worktreePathsByRepo: done })).toBe(true)
    expect(ready({ projects: [inferred[1]], worktreePathsByRepo: {} })).toBe(true)
    const settings = {
      localWindowsRuntimeDefault: { kind: 'windows-host' as const },
      wslDriveRuntimeAsk: { accountHold: { distro: 'Ubuntu', previousWslDistro: null } }
    }
    expect(
      releaseAccountHold({ projects: inferred, repos, settings, worktreePathsByRepo: done })
    ).toEqual({ wslDriveRuntimeAsk: {} })
  })
})
