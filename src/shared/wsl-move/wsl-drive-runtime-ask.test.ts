import { describe, expect, it } from 'vitest'
import type { LocalWindowsRuntimePreference } from '../execution-host/project-runtime-preference'
import {
  projectsPinnedBeforeGlobalSwitch,
  snoozeWslDriveRuntimeAsk,
  WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS,
  wslDriveRuntimeAskProjects,
  wslDriveRuntimeAsksGlobalDefault,
  type WslDriveRuntimeAskSettings
} from './wsl-drive-runtime-ask'

const NOW = 1_000_000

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

function asks(settings: WslDriveRuntimeAskSettings, isWindows = true, now = NOW) {
  return wslDriveRuntimeAskProjects({
    isWindows,
    now,
    settings,
    projects: [
      project('inherits'),
      project('pinned-wsl', { kind: 'wsl', distro: 'Debian' }),
      project('windows', { kind: 'windows-host' }),
      project('unc', { kind: 'wsl', distro: 'Ubuntu' }),
      project('remote', { kind: 'wsl', distro: 'Ubuntu' })
    ],
    repos: [
      repo('inherits', 'C:\\src\\a'),
      repo('pinned-wsl', 'D:/src/b'),
      repo('windows', 'C:\\src\\c'),
      repo('unc', '\\\\wsl.localhost\\Ubuntu\\home\\me\\d'),
      repo('remote', 'C:\\src\\e', 'runtime:server')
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

  it('is hidden off Windows', () => {
    expect(asks(WSL_DEFAULT, false)).toEqual([])
    expect(
      wslDriveRuntimeAsksGlobalDefault({ isWindows: false, settings: WSL_DEFAULT, now: NOW })
    ).toBe(false)
  })

  it('Not now holds one project back for 7 days and changes nothing else', () => {
    const state = snoozeWslDriveRuntimeAsk(undefined, { projectId: 'inherits' }, NOW)
    const settings = { ...WSL_DEFAULT, wslDriveRuntimeAsk: state }
    expect(state).toEqual({ projects: { inherits: NOW + WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS } })
    expect(asks(settings)).toEqual(['pinned-wsl:Debian'])
    expect(asks(settings, true, NOW + WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS)).toEqual([
      'inherits:Ubuntu',
      'pinned-wsl:Debian'
    ])
  })
})

describe('the global default ask', () => {
  it('asks about a WSL default until Not now, then again after 7 days', () => {
    const ask = (settings: WslDriveRuntimeAskSettings, now = NOW): boolean =>
      wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now })
    expect(ask(WSL_DEFAULT)).toBe(true)
    expect(ask({ localWindowsRuntimeDefault: { kind: 'windows-host' } })).toBe(false)
    const snoozed = {
      ...WSL_DEFAULT,
      wslDriveRuntimeAsk: snoozeWslDriveRuntimeAsk({ projects: { a: 5 } }, 'global-default', NOW)
    }
    expect(snoozed.wslDriveRuntimeAsk.projects).toEqual({ a: 5 })
    expect(ask(snoozed)).toBe(false)
    expect(ask(snoozed, NOW + WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS)).toBe(true)
  })

  it('switching it keeps every local project that inherits WSL in its distro', () => {
    const projects = [
      project('inherits'),
      project('explicit-inherit', { kind: 'inherit-global' }),
      project('windows', { kind: 'windows-host' }),
      project('unc-unsaved'),
      project('remote')
    ]
    const repos = [
      repo('inherits', 'C:\\src\\a'),
      repo('explicit-inherit', 'C:\\src\\b'),
      repo('windows', 'C:\\src\\c'),
      repo('unc-unsaved', '\\\\wsl.localhost\\Debian\\home\\me\\d'),
      repo('remote', '/srv/e', 'runtime:server')
    ]
    expect(
      projectsPinnedBeforeGlobalSwitch(projects, repos, { kind: 'wsl', distro: 'Ubuntu' })
    ).toEqual([
      { projectId: 'inherits', preference: { kind: 'wsl', distro: 'Ubuntu' } },
      { projectId: 'explicit-inherit', preference: { kind: 'wsl', distro: 'Ubuntu' } }
    ])
    expect(projectsPinnedBeforeGlobalSwitch(projects, repos, { kind: 'windows-host' })).toEqual([])
  })
})
