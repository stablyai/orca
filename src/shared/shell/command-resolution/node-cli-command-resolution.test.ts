import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getFnmDefaultAliasDirectories } from './fnm-default-alias-dirs'
import { resolveExecutableCommand } from './node-cli-command-resolution'

const directories: string[] = []
let previousFnmDir: string | undefined

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kairo-fnm-home-'))
  directories.push(dir)
  return dir
}

function writeExecutable(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '#!/bin/sh\nexit 0\n')
  chmodSync(path, 0o755)
}

beforeEach(() => {
  previousFnmDir = process.env.FNM_DIR
  delete process.env.FNM_DIR
})

afterEach(() => {
  if (previousFnmDir === undefined) {
    delete process.env.FNM_DIR
  } else {
    process.env.FNM_DIR = previousFnmDir
  }
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('fnm-managed CLI resolution', () => {
  it('resolves the default alias in fnm’s XDG data directory', () => {
    const home = tempHome()
    const codex = join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', 'codex')
    writeExecutable(codex)

    expect(getFnmDefaultAliasDirectories('linux', home)).toContain(
      join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin')
    )
    expect(
      resolveExecutableCommand('codex', {
        pathEnv: '/usr/local/bin:/usr/bin:/bin',
        homePath: home
      })
    ).toBe(codex)
  })

  it('honors an explicit FNM_DIR', () => {
    const home = tempHome()
    const fnmDir = join(home, 'custom-fnm')
    const codex = join(fnmDir, 'aliases', 'default', 'bin', 'codex')
    writeExecutable(codex)
    const previous = process.env.FNM_DIR
    process.env.FNM_DIR = fnmDir
    try {
      expect(getFnmDefaultAliasDirectories('linux', home)[0]).toBe(
        join(fnmDir, 'aliases', 'default', 'bin')
      )
      expect(
        resolveExecutableCommand('codex', {
          pathEnv: '/usr/local/bin:/usr/bin:/bin',
          homePath: home
        })
      ).toBe(codex)
    } finally {
      if (previous === undefined) {
        delete process.env.FNM_DIR
      } else {
        process.env.FNM_DIR = previous
      }
    }
  })
})
