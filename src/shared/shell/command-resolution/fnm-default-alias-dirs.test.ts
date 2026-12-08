import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getVersionManagerBinPaths, resolveCliCommand } from './node-cli-command-resolution'

const homes: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

function installFnmCli(platform: NodeJS.Platform, baseDir: string): string {
  const aliasDir = join(baseDir, 'aliases', 'default')
  const binDir = platform === 'win32' ? aliasDir : join(aliasDir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const cli = join(binDir, platform === 'win32' ? 'orca-fnm-cli.cmd' : 'orca-fnm-cli')
  writeFileSync(cli, '#!/bin/sh\n')
  chmodSync(cli, 0o755)
  return cli
}

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'orca-fnm-'))
  homes.push(home)
  vi.stubEnv('FNM_DIR', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.stubEnv('APPDATA', '')
  return home
}

describe.skipIf(process.platform === 'win32')('fnm default alias fallback', () => {
  it.each([
    ['linux', ['.local/share/fnm'], {}],
    ['darwin', ['.local/share/fnm', '.fnm'], {}],
    ['linux', ['xdg/fnm', '.local/share/fnm'], { XDG_DATA_HOME: 'xdg' }],
    ['linux', ['.local/share/fnm'], { XDG_DATA_HOME: 'relative/xdg' }],
    ['linux', ['custom-fnm', '.local/share/fnm'], { FNM_DIR: 'custom-fnm' }],
    ['linux', ['.fnm'], {}],
    ['darwin', ['Library/Application Support/fnm'], {}],
    ['win32', ['AppData/Roaming/fnm', '.fnm'], {}],
    ['win32', ['.fnm'], {}]
  ] as const)('%s resolves from %j with %j', (platform, baseDirs, env) => {
    const home = makeHome()
    for (const [name, dir] of Object.entries(env)) {
      vi.stubEnv(name, dir.startsWith('relative/') ? dir : join(home, dir))
    }
    const [expected] = baseDirs.map((baseDir) => installFnmCli(platform, join(home, baseDir)))

    expect(resolveCliCommand('orca-fnm-cli', { platform, homePath: home, pathEnv: '' })).toBe(
      expected
    )
  })

  it.each([
    ['linux', '.local/share/fnm', {}],
    ['darwin', 'custom-fnm', { FNM_DIR: 'custom-fnm' }],
    ['win32', 'AppData/Roaming/fnm', {}]
  ] as const)('%s still finds a CLI in legacy ~/.fnm beside %s', (platform, activeDir, env) => {
    const home = makeHome()
    for (const [name, dir] of Object.entries(env)) {
      vi.stubEnv(name, join(home, dir))
    }
    mkdirSync(join(home, activeDir, 'aliases', 'default', 'bin'), { recursive: true })
    const legacy = installFnmCli(platform, join(home, '.fnm'))

    expect(resolveCliCommand('orca-fnm-cli', { platform, homePath: home, pathEnv: '' })).toBe(
      legacy
    )
  })

  it('keeps POSIX PATH seeding on legacy ~/.fnm', () => {
    const home = makeHome()
    installFnmCli('darwin', join(home, '.local/share/fnm'))

    const fnmPaths = getVersionManagerBinPaths({ platform: 'darwin', homePath: home }).filter(
      (dir) => dir.endsWith(join('aliases', 'default', 'bin'))
    )
    expect(fnmPaths).toEqual([join(home, '.fnm', 'aliases', 'default', 'bin')])
  })
})
