import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCliCommand } from './node-cli-command-resolution'
import { getNvmPathSeedDirectories } from './nvm-version-directories'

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

it.skipIf(process.platform === 'win32')(
  'finds a CLI in every nvm base dir after a PATH miss, in nvm order',
  () => {
    const home = makeTempDir('orca-nvm-bases-')
    const xdgHome = join(home, 'xdg')
    const nvmDir = join(home, 'custom-nvm')
    vi.stubEnv('XDG_CONFIG_HOME', xdgHome)
    vi.stubEnv('NVM_DIR', nvmDir)
    // Lowest priority first, so each install has to win over the ones before it.
    for (const baseDir of [
      join(home, '.config', 'nvm'),
      join(home, '.nvm'),
      join(xdgHome, 'nvm'),
      nvmDir
    ]) {
      const binDir = join(baseDir, 'versions', 'node', 'v22.12.0', 'bin')
      mkdirSync(binDir, { recursive: true })
      const cli = join(binDir, 'orca-nvm-cli')
      writeFileSync(cli, '#!/bin/sh\n', { mode: 0o755 })
      expect(
        resolveCliCommand('orca-nvm-cli', { platform: 'linux', homePath: home, pathEnv: '' })
      ).toBe(cli)
    }
  }
)
