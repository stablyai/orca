import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliFsReadsSync } from './cli-fs-reads'
import { getVersionManagerBinPaths, resolveCliCommand } from './node-cli-command-resolution'
import { resolveCliCommandAsync } from './node-cli-command-async-resolution'
import { getNvmPathSeedDirectories, nvmVersionDirectories } from './nvm-version-directories'
import { buildPosixFallbackPathPrelude } from './posix-version-manager-bin-dirs'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function setupNvmVersions(homeDir: string, versions: readonly string[]): void {
  for (const version of versions) {
    mkdirSync(join(homeDir, '.nvm', 'versions', 'node', version, 'bin'), { recursive: true })
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('nvmVersionDirectories alias containment', () => {
  it('does not follow relative or absolute alias tokens outside the nvm alias directory', () => {
    const home = makeTempDir('orca-nvm-escape-')
    setupNvmVersions(home, ['v20.11.0', 'v22.0.0'])
    mkdirSync(join(home, '.nvm', 'alias'), { recursive: true })
    writeFileSync(join(home, 'outside-alias'), '20\n')

    writeFileSync(join(home, '.nvm', 'alias', 'default'), '../../outside-alias\n')
    expect(getNvmPathSeedDirectories(home)).toEqual([
      join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin'),
      join(home, '.nvm', 'versions', 'node', 'v20.11.0', 'bin')
    ])

    writeFileSync(join(home, '.nvm', 'alias', 'default'), `${join(home, 'outside-alias')}\n`)
    expect(getNvmPathSeedDirectories(home)).toEqual([
      join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin'),
      join(home, '.nvm', 'versions', 'node', 'v20.11.0', 'bin')
    ])
  })

  it('resolves nvm default aliases when the home directory name contains ".."', () => {
    const parent = makeTempDir('orca-nvm-dots-')
    const home = join(parent, 'user..dev')
    setupNvmVersions(home, ['v20.11.0', 'v22.0.0'])
    mkdirSync(join(home, '.nvm', 'alias', 'lts'), { recursive: true })
    writeFileSync(join(home, '.nvm', 'alias', 'default'), 'lts/iron\n')
    writeFileSync(join(home, '.nvm', 'alias', 'lts', 'iron'), 'v20.11.0\n')

    expect(getNvmPathSeedDirectories(home)).toEqual([
      join(home, '.nvm', 'versions', 'node', 'v20.11.0', 'bin'),
      join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin')
    ])
  })
})

function installNvmCli(baseDir: string, version: string, cliName = 'orca-nvm-cli'): string {
  const binDir = join(baseDir, 'versions', 'node', version, 'bin')
  mkdirSync(binDir, { recursive: true })
  const cli = join(binDir, cliName)
  writeFileSync(cli, '#!/bin/sh\n')
  chmodSync(cli, 0o755)
  return cli
}

function makeIsolatedHome(prefix: string): string {
  const home = makeTempDir(prefix)
  vi.stubEnv('NVM_DIR', '')
  vi.stubEnv('XDG_CONFIG_HOME', '')
  return home
}

describe.skipIf(process.platform === 'win32')('nvm NVM_DIR and XDG fallback', () => {
  it('resolves CLIs in NVM_DIR, XDG_CONFIG_HOME/nvm, and ~/.config/nvm in nvm order while keeping startup PATH on ~/.nvm', async () => {
    const cases: {
      name: string
      platform: NodeJS.Platform
      baseDirs: string[]
      env: Record<string, string>
    }[] = [
      {
        name: 'NVM_DIR ahead of XDG and ~/.nvm',
        platform: 'linux',
        baseDirs: ['custom-nvm', 'xdg/nvm', '.nvm'],
        env: { NVM_DIR: 'custom-nvm', XDG_CONFIG_HOME: 'xdg' }
      },
      {
        name: 'XDG_CONFIG_HOME/nvm ahead of ~/.nvm',
        platform: 'linux',
        baseDirs: ['xdg/nvm', '.nvm'],
        env: { XDG_CONFIG_HOME: 'xdg' }
      },
      {
        name: '~/.config/nvm fallback when XDG_CONFIG_HOME is unset',
        platform: 'darwin',
        baseDirs: ['.config/nvm'],
        env: {}
      },
      {
        name: 'ignores relative NVM_DIR and XDG_CONFIG_HOME',
        platform: 'linux',
        baseDirs: ['.config/nvm'],
        env: { NVM_DIR: 'relative/nvm', XDG_CONFIG_HOME: 'relative/xdg' }
      }
    ]

    for (const tc of cases) {
      const home = makeIsolatedHome('orca-nvm-order-')
      for (const [key, value] of Object.entries(tc.env)) {
        vi.stubEnv(key, value.startsWith('relative/') ? value : join(home, value))
      }
      const [expected] = tc.baseDirs.map((dir) => installNvmCli(join(home, dir), 'v22.12.0'))
      expect(
        resolveCliCommand('orca-nvm-cli', { platform: tc.platform, homePath: home, pathEnv: '' }),
        tc.name
      ).toBe(expected)
      expect(
        await resolveCliCommandAsync('orca-nvm-cli', {
          platform: tc.platform,
          homePath: home,
          pathEnv: ''
        }),
        `${tc.name} (async)`
      ).toBe(expected)
    }

    // When XDG_CONFIG_HOME is unset, nvm defaults to ~/.nvm ahead of ~/.config/nvm.
    const unsetXdgHome = makeIsolatedHome('orca-nvm-unset-xdg-')
    const legacyCli = installNvmCli(join(unsetXdgHome, '.nvm'), 'v20.11.0')
    installNvmCli(join(unsetXdgHome, '.config', 'nvm'), 'v22.12.0')
    expect(
      resolveCliCommand('orca-nvm-cli', {
        platform: 'darwin',
        homePath: unsetXdgHome,
        pathEnv: ''
      })
    ).toBe(legacyCli)

    // Each nvm base dir honors its own alias/default, and misses fall through to ~/.nvm.
    const aliasHome = makeIsolatedHome('orca-nvm-alias-')
    const xdgNvm = join(aliasHome, '.config', 'nvm')
    const defaultCli = installNvmCli(xdgNvm, 'v20.11.0', 'default-cli')
    installNvmCli(xdgNvm, 'v22.12.0', 'default-cli')
    mkdirSync(join(xdgNvm, 'alias'), { recursive: true })
    writeFileSync(join(xdgNvm, 'alias', 'default'), '20\n')
    const legacyOnlyCli = installNvmCli(join(aliasHome, '.nvm'), 'v22.12.0', 'legacy-only-cli')
    expect(
      resolveCliCommand('default-cli', { platform: 'linux', homePath: aliasHome, pathEnv: '' })
    ).toBe(defaultCli)
    expect(
      resolveCliCommand('legacy-only-cli', {
        platform: 'linux',
        homePath: aliasHome,
        pathEnv: ''
      })
    ).toBe(legacyOnlyCli)

    // Deduplicate when NVM_DIR points at ~/.nvm with a trailing slash.
    const dedupeHome = makeIsolatedHome('orca-nvm-dedupe-')
    setupNvmVersions(dedupeHome, ['v22.12.0'])
    vi.stubEnv('NVM_DIR', `${join(dedupeHome, '.nvm')}/`)
    expect(runCliFsReadsSync(nvmVersionDirectories('linux', dedupeHome))).toEqual([
      join(dedupeHome, '.nvm', 'versions', 'node', 'v22.12.0', 'bin')
    ])

    // Startup PATH seeding stays on legacy ~/.nvm only so stale XDG/NVM_DIR installs cannot shadow launch Node.
    const seedHome = makeIsolatedHome('orca-nvm-seed-')
    const customNvm = join(seedHome, 'custom-nvm')
    vi.stubEnv('NVM_DIR', customNvm)
    installNvmCli(customNvm, 'v22.12.0', 'node')
    installNvmCli(join(seedHome, '.config', 'nvm'), 'v22.12.0', 'node')
    const seededNvmDirs = getVersionManagerBinPaths({
      platform: 'darwin',
      homePath: seedHome
    }).filter((dir) => dir.includes(join('versions', 'node')))
    expect(seededNvmDirs).toEqual([])
  })

  it('adds ~/.config/nvm bins in the POSIX fallback PATH prelude without breaking spaces in HOME', () => {
    const parent = makeTempDir('orca-nvm-prelude-')
    const home = join(parent, 'my home')
    const binDir = join(home, '.config', 'nvm', 'versions', 'node', 'v22.12.0', 'bin')
    mkdirSync(binDir, { recursive: true })

    const out = execFileSync(
      '/bin/sh',
      ['-c', `${buildPosixFallbackPathPrelude()}\nprintf '%s' "$PATH"`],
      {
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        encoding: 'utf8'
      }
    )
    expect(out.split(':')).toContain(binDir)
  })
})
