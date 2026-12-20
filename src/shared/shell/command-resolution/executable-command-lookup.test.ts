import { describe, expect, it } from 'vitest'
import {
  executableCommandLookup,
  isSpawnableCommand,
  type ResolveCommandOptions
} from './node-cli-command-resolution'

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

  it('keeps literal lookup for explicit Windows extensions and POSIX paths', () => {
    const explicitWin = runExecutableLookup(
      'C:\\Users\\alice\\.local\\bin\\claude.exe',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['C:\\Users\\alice\\.local\\bin\\claude.exe.cmd']
    )
    expect(explicitWin.result).toBeNull()
    expect(explicitWin.probed).toEqual(['C:\\Users\\alice\\.local\\bin\\claude.exe'])

    const literalFallback = runExecutableLookup(
      'C:\\Users\\alice\\bin\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['C:\\Users\\alice\\bin\\claude']
    )
    expect(literalFallback.result).toBe('C:\\Users\\alice\\bin\\claude')
    expect(literalFallback.probed).toEqual([
      'C:\\Users\\alice\\bin\\claude.cmd',
      'C:\\Users\\alice\\bin\\claude.exe',
      'C:\\Users\\alice\\bin\\claude.bat',
      'C:\\Users\\alice\\bin\\claude'
    ])

    const posixOverride = runExecutableLookup(
      '~/bin/claude',
      { platform: 'linux', homePath: '/home/alice' },
      ['/home/alice/bin/claude']
    )
    expect(posixOverride.result).toBe('/home/alice/bin/claude')
    expect(posixOverride.probed).toEqual(['/home/alice/bin/claude'])

    for (const platform of ['linux', 'darwin'] as const) {
      const posixBackslashTilde = runExecutableLookup(
        '~\\bin/claude',
        { platform, homePath: '/home/alice' },
        ['/home/alice/bin/claude']
      )
      expect(posixBackslashTilde.result).toBe('/home/alice/bin/claude')
      expect(posixBackslashTilde.probed).toEqual(['/home/alice/bin/claude'])
    }

    const posixInteriorBackslash = runExecutableLookup(
      '~\\bin\\claude',
      { platform: 'linux', homePath: '/home/alice' },
      ['/home/alice/bin/claude']
    )
    expect(posixInteriorBackslash.result).toBeNull()
    expect(posixInteriorBackslash.probed).toEqual(['/home/alice/bin\\claude'])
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
