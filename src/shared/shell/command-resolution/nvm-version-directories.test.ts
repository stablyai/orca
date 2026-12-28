import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCliFsReadsSync } from './cli-fs-reads'
import { getNvmVersionDirectories, nvmVersionDirectories } from './nvm-version-directories'
import { buildPosixFallbackPathPrelude } from './posix-version-manager-bin-dirs'

const tempDirs: string[] = []
const envBackup = {
  NVM_DIR: process.env.NVM_DIR,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME
}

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
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  for (const [name, value] of Object.entries(envBackup)) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
})

describe('nvmVersionDirectories alias containment', () => {
  it('does not follow relative or absolute alias tokens outside the nvm alias directory', () => {
    const home = makeTempDir('orca-nvm-escape-')
    setupNvmVersions(home, ['v20.11.0', 'v22.0.0'])
    mkdirSync(join(home, '.nvm', 'alias'), { recursive: true })
    writeFileSync(join(home, 'outside-alias'), '20\n')

    writeFileSync(join(home, '.nvm', 'alias', 'default'), '../../outside-alias\n')
    expect(getNvmVersionDirectories(home)).toEqual([
      join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin'),
      join(home, '.nvm', 'versions', 'node', 'v20.11.0', 'bin')
    ])

    writeFileSync(join(home, '.nvm', 'alias', 'default'), `${join(home, 'outside-alias')}\n`)
    expect(getNvmVersionDirectories(home)).toEqual([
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

    expect(getNvmVersionDirectories(home)).toEqual([
      join(home, '.nvm', 'versions', 'node', 'v20.11.0', 'bin'),
      join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin')
    ])
  })
})

it('finds nvm versions from NVM_DIR and XDG_CONFIG_HOME in nvm order', () => {
  const home = makeTempDir('orca-nvm-home-')
  const nvmDir = makeTempDir('orca-nvm-custom-')
  const xdgConfig = makeTempDir('orca-nvm-xdg-')
  const setup = (base: string, version: string) =>
    mkdirSync(join(base, 'versions', 'node', version, 'bin'), { recursive: true })
  setup(nvmDir, 'v24.1.0')
  setup(join(xdgConfig, 'nvm'), 'v22.1.0')
  setup(join(home, '.nvm'), 'v20.1.0')
  setup(join(home, '.config', 'nvm'), 'v18.1.0')

  process.env.NVM_DIR = nvmDir
  process.env.XDG_CONFIG_HOME = xdgConfig

  expect(runCliFsReadsSync(nvmVersionDirectories(home))).toEqual([
    join(nvmDir, 'versions', 'node', 'v24.1.0', 'bin'),
    join(xdgConfig, 'nvm', 'versions', 'node', 'v22.1.0', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v20.1.0', 'bin'),
    join(home, '.config', 'nvm', 'versions', 'node', 'v18.1.0', 'bin')
  ])
})

it('includes the config nvm directory in the POSIX fallback PATH prelude', () => {
  expect(buildPosixFallbackPathPrelude()).toContain('"$HOME"/.config/nvm/versions/node/*/bin')
})
