import { describe, expect, it } from 'vitest'
import type { LocalWindowsRuntimePreference } from '../execution-host/project-runtime-preference'
import {
  snoozeWslDriveRuntimeAsk,
  WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS,
  wslDriveRuntimeAskProjects,
  wslDriveRuntimeAsksGlobalDefault,
  type DriveShares,
  type WslDriveRuntimeAskSettings
} from './wsl-drive-runtime-ask'
import { planGlobalSwitchToWindows } from './wsl-drive-runtime-global-switch'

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

function asks(
  settings: WslDriveRuntimeAskSettings,
  options: { isWindows?: boolean; now?: number; shares?: DriveShares } = {}
) {
  return wslDriveRuntimeAskProjects({
    isWindows: options.isWindows ?? true,
    now: options.now ?? NOW,
    settings,
    driveShares: options.shares ?? SHARES,
    projects: [
      project('inherits'),
      project('pinned-wsl', { kind: 'wsl', distro: 'Debian' }),
      project('windows', { kind: 'windows-host' }),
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
      repo('unc', '\\\\wsl.localhost\\Ubuntu\\home\\me\\d'),
      repo('remote', 'C:\\src\\e', 'runtime:server'),
      repo('mapped', 'W:\\home\\me\\f'),
      repo('mapped-dollar', 'x:\\home\\me\\g'),
      repo('unknown-drive', 'E:\\src\\h')
    ]
  }).map((ask) => `${ask.projectId}:${ask.distro}`)
}

describe('wslDriveRuntimeAskProjects', () => {
  it('asks only about local Windows-drive projects whose runtime is WSL', () => {
    expect(asks(WSL_DEFAULT)).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
    expect(asks({ localWindowsRuntimeDefault: { kind: 'windows-host' } })).toEqual([
      'pinned-wsl:Debian'
    ])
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
      wslDriveRuntimeAsksGlobalDefault({ isWindows: false, settings: WSL_DEFAULT, now: NOW })
    ).toBe(false)
  })

  it('one Not now holds every ask back for 7 days and changes nothing else', () => {
    const settings = { ...WSL_DEFAULT, wslDriveRuntimeAsk: snoozeWslDriveRuntimeAsk(NOW) }
    expect(settings.wslDriveRuntimeAsk).toEqual({ notNowUntil: NOW + WEEK })
    expect(asks(settings)).toEqual([])
    expect(wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now: NOW })).toBe(false)
    expect(asks(settings, { now: NOW + WEEK })).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
  })

  it('treats a snooze further out than 7 days as lapsed, for a clock set back', () => {
    const settings = { ...WSL_DEFAULT, wslDriveRuntimeAsk: { notNowUntil: NOW + WEEK + 1 } }
    expect(asks(settings)).toEqual(['inherits:Ubuntu', 'pinned-wsl:Debian'])
  })
})

describe('the global default ask', () => {
  it('asks only about a WSL default that names a distro', () => {
    const ask = (settings: WslDriveRuntimeAskSettings): boolean =>
      wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now: NOW })
    expect(ask(WSL_DEFAULT)).toBe(true)
    expect(ask({ localWindowsRuntimeDefault: { kind: 'windows-host' } })).toBe(false)
    expect(ask({ localWindowsRuntimeDefault: { kind: 'wsl', distro: null } })).toBe(false)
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
  const plan = (localAccountRuntime: 'auto' | 'host' | 'wsl', distro: string | null = 'Ubuntu') =>
    planGlobalSwitchToWindows({
      projects,
      repos,
      worktreePathsByRepo,
      globalDefault: { kind: 'wsl', distro },
      localAccountRuntime
    })

  it('keeps each local project inheriting WSL in its distro, unless a path infers another', () => {
    expect(plan('auto')?.pins.map((pin) => pin.projectId)).toEqual([
      'inherits',
      'explicit-inherit',
      'mixed-same'
    ])
    expect(plan('auto')?.pins[0]?.preference).toEqual({ kind: 'wsl', distro: 'Ubuntu' })
  })

  it('holds an auto account target in WSL in the same save that flips the default', () => {
    expect(plan('auto')?.settings).toEqual({
      localAccountRuntime: 'wsl',
      localAccountWslDistro: 'Ubuntu',
      localWindowsRuntimeDefault: { kind: 'windows-host' }
    })
    expect(plan('host')?.settings).toEqual({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
  })

  it('offers nothing for a default without a distro', () => {
    expect(plan('auto', null)).toBeNull()
  })
})
