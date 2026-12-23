import { describe, expect, it } from 'vitest'
import type { LocalWindowsRuntimePreference } from '../execution-host/project-runtime-preference'
import {
  blockingGlobalConflicts,
  declineWslDriveRuntimeGlobalAsk,
  markWslDriveRuntimeAskAnswered,
  snoozeWslDriveRuntimeAsk,
  WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS,
  wslDriveRuntimeAskProjects,
  wslDriveRuntimeAsksGlobalDefault,
  type DriveShares,
  type WslDriveRuntimeAskSettings
} from './wsl-drive-runtime-ask'
import { planGlobalSwitchToWindows, releaseAccountHold } from './wsl-drive-runtime-global-switch'

const NOW = 1_000_000
const WEEK = WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS

function project(id: string, preference?: LocalWindowsRuntimePreference) {
  return {
    id,
    displayName: id,
    sourceRepoIds: [`${id}-repo`],
    localWindowsRuntimePreference: preference
  }
}

function repo(id: string, path: string, executionHostId?: `runtime:${string}`) {
  return { id: `${id}-repo`, path, connectionId: null, executionHostId }
}

const WSL_DEFAULT: WslDriveRuntimeAskSettings = {
  localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
}
const SHARES: DriveShares = { D: null, W: '\\\\wsl.localhost\\Ubuntu', X: '\\\\wsl$\\Debian' }

type AskOptions = { isWindows?: boolean; now?: number; shares?: DriveShares }

function asks(settings: WslDriveRuntimeAskSettings, options: AskOptions = {}) {
  return askProjects(settings, options).map((ask) => `${ask.projectId}:${ask.distro}`)
}

function askProjects(settings: WslDriveRuntimeAskSettings, options: AskOptions = {}) {
  return wslDriveRuntimeAskProjects({
    isWindows: options.isWindows ?? true,
    now: options.now ?? NOW,
    settings,
    driveShares: options.shares ?? SHARES,
    projects: [
      project('inherits'),
      project('pinned-wsl', { kind: 'wsl', distro: 'Debian' }),
      project('windows', { kind: 'windows-host' }),
      project('windows-git', { kind: 'wsl', distro: 'Debian', git: 'windows-host' }),
      project('unc', { kind: 'wsl', distro: 'Ubuntu' }),
      project('remote', { kind: 'wsl', distro: 'Ubuntu' }),
      project('mapped', { kind: 'wsl', distro: 'Ubuntu' }),
      project('mapped-dollar', { kind: 'wsl', distro: 'Ubuntu' }),
      project('unknown-drive', { kind: 'wsl', distro: 'Ubuntu' })
    ],
    repos: [
      repo('inherits', 'C:\\src\\a'),
      repo('pinned-wsl', 'D:/src/b'),
      repo('windows', 'C:\\src\\c'),
      repo('windows-git', 'C:\\src\\i'),
      repo('unc', '\\\\wsl.localhost\\Ubuntu\\home\\me\\d'),
      repo('remote', 'C:\\src\\e', 'runtime:server'),
      repo('mapped', 'W:\\home\\me\\f'),
      repo('mapped-dollar', 'x:\\home\\me\\g'),
      repo('unknown-drive', 'E:\\src\\h')
    ]
  })
}

describe('wslDriveRuntimeAskProjects', () => {
  it('asks only about local Windows-drive projects whose runtime and Git are WSL', () => {
    expect(asks(WSL_DEFAULT)).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
    expect(asks({ localWindowsRuntimeDefault: { kind: 'windows-host' } })).toEqual([
      'pinned-wsl:Debian'
    ])
  })

  it('still asks when a Windows Git pin names no distro, which runs Git in WSL', () => {
    const blank = wslDriveRuntimeAskProjects({
      isWindows: true,
      now: NOW,
      settings: WSL_DEFAULT,
      driveShares: SHARES,
      projects: [project('blank-git', { kind: 'wsl', distro: '', git: 'windows-host' })],
      repos: [repo('blank-git', 'C:\\src\\j')]
    })
    expect(blank.map((ask) => `${ask.projectId}:${ask.distro}`)).toEqual(['blank-git:Ubuntu'])
  })

  it('leaves out drives mapped to a distro share, and drives not yet known', () => {
    const all = asks(WSL_DEFAULT, { shares: { D: null, E: null, W: null, X: null } })
    expect(all).toContain('mapped:Ubuntu')
    expect(all).toContain('unknown-drive:Ubuntu')
    expect(asks(WSL_DEFAULT)).not.toContain('mapped:Ubuntu')
    expect(asks(WSL_DEFAULT)).not.toContain('mapped-dollar:Ubuntu')
    expect(asks(WSL_DEFAULT)).not.toContain('unknown-drive:Ubuntu')
  })

  it('asks a project mixing a Windows-drive repo with WSL or remote ones, flagging the WSL folder', () => {
    const run = (paths: [string, `runtime:${string}`?][]) =>
      wslDriveRuntimeAskProjects({
        isWindows: true,
        now: NOW,
        settings: WSL_DEFAULT,
        driveShares: SHARES,
        projects: [{ ...project('mix'), sourceRepoIds: paths.map((_, i) => `r${i}`) }],
        repos: paths.map(([path, host], i) => ({ ...repo('x', path, host), id: `r${i}` }))
      }).map((ask) => ask.hasWslFolder)
    expect(run([['C:\\src\\a'], ['/srv/b', 'runtime:server']])).toEqual([false])
    expect(run([['C:\\src\\a'], ['\\\\wsl.localhost\\Ubuntu\\home\\b']])).toEqual([true])
    expect(run([['C:\\src\\a'], ['W:\\home\\b']])).toEqual([true])
    expect(run([['\\\\wsl.localhost\\Ubuntu\\home\\b']])).toEqual([])
    expect(run([['C:\\src\\a'], ['E:\\unknown']])).toEqual([])
  })

  it('is hidden off Windows', () => {
    expect(asks(WSL_DEFAULT, { isWindows: false })).toEqual([])
    expect(
      wslDriveRuntimeAsksGlobalDefault({
        isWindows: false,
        settings: WSL_DEFAULT,
        now: NOW,
        askable: askProjects(WSL_DEFAULT)
      })
    ).toBe(false)
  })

  it('one Not now holds every ask back for 7 days and changes nothing else', () => {
    const settings = {
      ...WSL_DEFAULT,
      wslDriveRuntimeAsk: snoozeWslDriveRuntimeAsk(undefined, NOW)
    }
    expect(settings.wslDriveRuntimeAsk).toEqual({ notNowUntil: NOW + WEEK })
    expect(asks(settings)).toEqual([])
    expect(
      wslDriveRuntimeAsksGlobalDefault({
        isWindows: true,
        settings,
        now: NOW,
        askable: askProjects(WSL_DEFAULT)
      })
    ).toBe(false)
    expect(asks(settings, { now: NOW + WEEK })).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
  })

  it('treats a snooze further out than 7 days as lapsed, for a clock set back', () => {
    const settings = { ...WSL_DEFAULT, wslDriveRuntimeAsk: { notNowUntil: NOW + WEEK + 1 } }
    expect(asks(settings)).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
  })
})

describe('project card order', () => {
  it('puts unanswered projects before answered ones, so a later project is still asked', () => {
    const settings = {
      ...WSL_DEFAULT,
      wslDriveRuntimeAsk: { answeredProjectIds: ['inherits'] }
    }
    expect(asks(settings)).toEqual(['pinned-wsl:Debian', 'inherits:Ubuntu'])
  })
})

describe('the global default ask', () => {
  const ask = (settings: WslDriveRuntimeAskSettings, askable = askProjects(WSL_DEFAULT)): boolean =>
    wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now: NOW, askable })

  it('asks only about a WSL default that names a distro', () => {
    expect(ask(WSL_DEFAULT)).toBe(true)
    expect(ask({ localWindowsRuntimeDefault: { kind: 'windows-host' } })).toBe(false)
    expect(ask({ localWindowsRuntimeDefault: { kind: 'wsl', distro: null } })).toBe(false)
  })

  it('never asks a setup with no Windows-drive project running in WSL', () => {
    expect(ask(WSL_DEFAULT, [])).toBe(false)
  })

  it('stops asking for good after Don’t ask again, unlike a Not now that lapses', () => {
    const declined = {
      ...WSL_DEFAULT,
      wslDriveRuntimeAsk: declineWslDriveRuntimeGlobalAsk({ notNowUntil: 5 })
    }
    expect(declined.wslDriveRuntimeAsk).toEqual({ notNowUntil: 5, globalDefaultDeclined: true })
    expect(ask(declined)).toBe(false)
    expect(
      wslDriveRuntimeAsksGlobalDefault({
        isWindows: true,
        settings: declined,
        now: NOW + 52 * WEEK,
        askable: askProjects(WSL_DEFAULT)
      })
    ).toBe(false)
    // Project cards still ask on their own schedule.
    expect(asks(declined)).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
  })
})

describe('planGlobalSwitchToWindows', () => {
  const projects = [
    project('inherits'),
    project('explicit-inherit', { kind: 'inherit-global' }),
    project('windows', { kind: 'windows-host' }),
    project('mixed-same', undefined),
    project('unc-other'),
    project('worktree-other'),
    project('remote')
  ]
  projects[3].sourceRepoIds = ['mixed-a', 'mixed-b']
  const repos = [
    repo('inherits', 'C:\\src\\a'),
    repo('explicit-inherit', 'C:\\src\\b'),
    repo('windows', 'C:\\src\\c'),
    { ...repo('x', 'C:\\src\\mixed'), id: 'mixed-a' },
    { ...repo('x', '\\\\wsl.localhost\\Ubuntu\\home\\me\\m'), id: 'mixed-b' },
    repo('unc-other', '\\\\wsl.localhost\\Debian\\home\\me\\d'),
    repo('worktree-other', 'C:\\src\\w'),
    repo('remote', '/srv/e', 'runtime:server')
  ]
  const worktreePathsByRepo = { 'worktree-other-repo': ['\\\\wsl$\\Debian\\home\\me\\wt'] }
  const plan = (
    localAccountRuntime: 'auto' | 'host' | 'wsl',
    distro: string | null = 'Ubuntu',
    list = projects
  ) =>
    planGlobalSwitchToWindows({
      projects: list,
      repos,
      worktreePathsByRepo,
      settings: {
        localWindowsRuntimeDefault: { kind: 'wsl', distro },
        localAccountRuntime,
        localAccountWslDistro: 'Old'
      }
    })

  it('keeps each local project inheriting WSL in its distro, and asks first about one whose paths infer another', () => {
    expect(plan('auto')?.pins.map((pin) => pin.projectId)).toEqual([
      'inherits',
      'explicit-inherit',
      'mixed-same'
    ])
    expect(plan('auto')?.pins[0]?.preference).toEqual({ kind: 'wsl', distro: 'Ubuntu' })
    // A C: checkout with a Debian workspace can't keep both; a project wholly in Debian is unaffected.
    expect(plan('auto')?.conflicts).toEqual(['worktree-other'])
  })

  it('holds an auto account target in WSL in the same save that flips the default, and records it', () => {
    expect(plan('auto')?.settings).toEqual({
      localAccountRuntime: 'wsl',
      localAccountWslDistro: 'Ubuntu',
      wslDriveRuntimeAsk: { accountHold: { distro: 'Ubuntu', previousWslDistro: 'Old' } },
      localWindowsRuntimeDefault: { kind: 'windows-host' }
    })
    expect(plan('host')?.settings).toEqual({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
  })

  it('holds the account target for an explicitly WSL project even with nothing to pin', () => {
    const explicit = [project('inherits', { kind: 'wsl', distro: 'Ubuntu' })]
    expect(plan('auto', 'Ubuntu', explicit)?.pins).toEqual([])
    expect(plan('auto', 'Ubuntu', explicit)?.settings.localAccountRuntime).toBe('wsl')
    expect(
      plan('auto', 'Ubuntu', [project('inherits', { kind: 'windows-host' })])?.settings
    ).toEqual({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
  })

  it('offers nothing for a default without a distro', () => {
    expect(plan('auto', null)).toBeNull()
  })

  it('lets the global ask show once a conflict card is answered, or when the conflict has no card', () => {
    const conflicts = plan('auto')?.conflicts ?? []
    const card = { projectId: 'worktree-other', displayName: 'w', distro: 'Ubuntu' }
    const askable = [{ ...card, cloneUrl: null, hasWslFolder: false, otherDistro: 'Debian' }]
    expect(blockingGlobalConflicts(conflicts, askable, WSL_DEFAULT)).toEqual(['worktree-other'])
    const stale = { notNowUntil: 5, answeredProjectIds: ['removed'] }
    const answered = markWslDriveRuntimeAskAnswered(stale, 'worktree-other', ['worktree-other'])
    expect(answered).toEqual({ notNowUntil: 5, answeredProjectIds: ['worktree-other'] })
    const settings = { ...WSL_DEFAULT, wslDriveRuntimeAsk: answered }
    expect(blockingGlobalConflicts(conflicts, askable, settings)).toEqual([])
    // On a drive not yet known it has no card, so it can't hold the global ask forever.
    expect(blockingGlobalConflicts(conflicts, [], WSL_DEFAULT)).toEqual([])
  })
})

describe('releaseAccountHold', () => {
  const hold = { distro: 'Ubuntu', previousWslDistro: 'Old' }
  const settings = {
    localWindowsRuntimeDefault: { kind: 'windows-host' } as const,
    localAccountRuntime: 'wsl' as const,
    localAccountWslDistro: 'Ubuntu',
    wslDriveRuntimeAsk: { notNowUntil: 5, accountHold: hold }
  }
  const projects = [
    project('a', { kind: 'wsl', distro: 'Ubuntu' }),
    project('b', { kind: 'windows-host' })
  ]
  const repos = [repo('a', 'C:\\src\\a'), repo('b', 'C:\\src\\b')]

  it('waits while a local project still runs in WSL', () => {
    expect(releaseAccountHold({ projects, repos, settings })).toBeNull()
  })

  it('returns the target to auto once the last WSL project went to Windows', () => {
    expect(releaseAccountHold({ projects, repos, settings, windowsProjectId: 'a' })).toEqual({
      wslDriveRuntimeAsk: { notNowUntil: 5 },
      localAccountRuntime: 'auto',
      localAccountWslDistro: 'Old'
    })
  })

  it('releases once the last WSL project is removed, but not while one runs in WSL by its UNC path', () => {
    const windowsOnly = [project('b', { kind: 'windows-host' })]
    expect(releaseAccountHold({ projects: windowsOnly, repos, settings })).toMatchObject({
      localAccountRuntime: 'auto'
    })
    const inferred = [...windowsOnly, project('u')]
    const uncRepos = [...repos, repo('u', '\\\\wsl.localhost\\Debian\\home\\me\\u')]
    expect(releaseAccountHold({ projects: inferred, repos: uncRepos, settings })).toBeNull()
  })

  it('leaves a target the user changed since, and one it never held', () => {
    const changed = { ...settings, localAccountWslDistro: 'Debian' }
    expect(
      releaseAccountHold({ projects, repos, settings: changed, windowsProjectId: 'a' })
    ).toEqual({ wslDriveRuntimeAsk: { notNowUntil: 5 } })
    const notHeld = { ...settings, wslDriveRuntimeAsk: {} }
    expect(
      releaseAccountHold({ projects, repos, settings: notHeld, windowsProjectId: 'a' })
    ).toBeNull()
  })
})
