import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveCliCommand } from './node-cli-command-resolution'

it('finds fnm CLIs in the Linux data directory and honors explicit fnm locations', () => {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-fnm-'))
  try {
    const command = 'orca-fnm-test-cli'
    const modern = join(homePath, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', command)
    const xdg = join(homePath, 'data', 'fnm', 'aliases', 'default', 'bin', command)
    const custom = join(homePath, 'custom-fnm', 'aliases', 'default', 'bin', command)
    for (const executable of [modern, xdg, custom]) {
      mkdirSync(dirname(executable), { recursive: true })
      writeFileSync(executable, '#!/bin/sh\n')
      chmodSync(executable, 0o755)
    }
    const options = { homePath, pathEnv: '', platform: 'linux' as const }

    vi.stubEnv('FNM_DIR', undefined)
    vi.stubEnv('XDG_DATA_HOME', undefined)
    expect(resolveCliCommand(command, options)).toBe(modern)

    vi.stubEnv('XDG_DATA_HOME', join(homePath, 'data'))
    expect(resolveCliCommand(command, options)).toBe(xdg)

    vi.stubEnv('FNM_DIR', join(homePath, 'custom-fnm'))
    expect(resolveCliCommand(command, options)).toBe(custom)
    expect(resolveCliCommand(command, { ...options, installDirAllowed: () => false })).toBe(command)
  } finally {
    vi.unstubAllEnvs()
    rmSync(homePath, { recursive: true, force: true })
  }
})
