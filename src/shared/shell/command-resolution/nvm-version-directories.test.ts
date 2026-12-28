import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getNvmVersionDirectories } from './nvm-version-directories'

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
