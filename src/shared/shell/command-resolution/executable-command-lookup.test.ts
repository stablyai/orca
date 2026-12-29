import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cliCommandsLookup,
  executableCommandLookup,
  isSpawnableCommand,
  type ResolveCommandOptions
} from './node-cli-command-resolution'
import { getWindowsLookupOnlyCliInstallDirectories } from './system-cli-install-dirs'

function runExecutableLookup(
  command: string,
  options: ResolveCommandOptions,
  runnablePaths: readonly string[]
): { result: string | null; probed: string[] } {
  const runnable = new Set(runnablePaths)
  const probed: string[] = []
  const generator = executableCommandLookup(command, options)
  let step = generator.next()
  while (!step.done) {
    if (step.value.kind !== 'runnable') {
      throw new Error(`Unexpected fs read kind: ${step.value.kind}`)
    }
    probed.push(step.value.path)
    step = generator.next(runnable.has(step.value.path))
  }
  return { result: step.value, probed }
}

describe('executableCommandLookup', () => {
  it('resolves Windows executable extensions for extensionless absolute overrides', () => {
    const { result, probed } = runExecutableLookup(
      'C:\\Users\\alice\\.local\\bin\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['C:\\Users\\alice\\.local\\bin\\claude.exe']
    )

    expect(result).toBe('C:\\Users\\alice\\.local\\bin\\claude.exe')
    expect(result !== null && isSpawnableCommand('win32', result)).toBe(true)
    expect(probed).toEqual([
      'C:\\Users\\alice\\.local\\bin\\claude.cmd',
      'C:\\Users\\alice\\.local\\bin\\claude.exe'
    ])
  })

  it('prefers .cmd over an extensionless POSIX shim for tilde-prefixed Windows overrides', () => {
    const { result, probed } = runExecutableLookup(
      '~\\AppData\\Roaming\\npm\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      [
        'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude',
        'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd'
      ]
    )

    expect(result).toBe('C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd')
    expect(result !== null && isSpawnableCommand('win32', result)).toBe(true)
    expect(probed).toEqual(['C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd'])
  })

  it('handles forward-slash, UNC, directory, and drive-relative Windows paths safely', () => {
    const forwardSlash = runExecutableLookup(
      'C:/Users/alice/.local/bin/claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['C:/Users/alice/.local/bin/claude.exe']
    )
    expect(forwardSlash.result).toBe('C:/Users/alice/.local/bin/claude.exe')

    const unc = runExecutableLookup(
      '\\\\server\\share\\bin\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['\\\\server\\share\\bin\\claude.cmd']
    )
    expect(unc.result).toBe('\\\\server\\share\\bin\\claude.cmd')

    for (const dirLike of [
      'C:\\Users\\alice\\bin\\',
      'C:\\Users\\alice\\bin\\.',
      '\\\\server\\share',
      '~\\'
    ]) {
      const res = runExecutableLookup(
        dirLike,
        { platform: 'win32', homePath: 'C:\\Users\\alice' },
        [`${dirLike}.cmd`, 'C:\\Users\\alice.cmd']
      )
      expect(res.result).toBeNull()
      expect(res.probed.every((p) => !p.endsWith('.cmd'))).toBe(true)
    }

    const driveRelative = runExecutableLookup(
      'C:claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice', pathEnv: 'C:\\bin' },
      ['C:\\bin\\C:claude.cmd']
    )
    expect(driveRelative.result).toBeNull()
    expect(driveRelative.probed).toEqual([])
  })
})

describe('Windows lookup-only CLI install directories', () => {
  it('discovers doubao.exe under the default LocalAppData install folder when absent from PATH', () => {
    const homePath = 'C:\\Users\\alice'
    const expected = join(
      homePath,
      'AppData',
      'Local',
      'doubao_cli',
      'app',
      'current',
      'doubao.exe'
    )
    const runnable = new Set([expected])
    const generator = cliCommandsLookup(['doubao'], {
      platform: 'win32',
      homePath,
      skipPathSearch: true
    })
    let step = generator.next()
    while (!step.done) {
      if (step.value.kind === 'runnable') {
        step = generator.next(runnable.has(step.value.path))
      } else if (step.value.kind === 'dirs') {
        step = generator.next(null)
      } else {
        throw new Error(`Unexpected fs read kind: ${step.value.kind}`)
      }
    }
    expect(step.value.get('doubao')).toBe(expected)
  })

  it('reads LocalAppData case-insensitively with a default fallback and skips POSIX hosts', () => {
    const homePath = 'C:\\Users\\alice'
    expect(
      getWindowsLookupOnlyCliInstallDirectories('win32', homePath, {
        LocalAppData: 'D:\\LocalData'
      })
    ).toEqual([
      join('D:\\LocalData', 'doubao_cli', 'app', 'current'),
      join(homePath, 'AppData', 'Local', 'doubao_cli', 'app', 'current')
    ])
    expect(getWindowsLookupOnlyCliInstallDirectories('darwin', homePath)).toEqual([])
    expect(getWindowsLookupOnlyCliInstallDirectories('linux', homePath)).toEqual([])
  })
})
