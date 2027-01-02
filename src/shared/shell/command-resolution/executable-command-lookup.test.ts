import { describe, expect, it } from 'vitest'
import {
  envWithPathRelativeTo,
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

describe('envWithPathRelativeTo', () => {
  it('resolves lowercase Windows path keys and removes alternate-case PATH twins', () => {
    const lowercase = envWithPathRelativeTo({ path: '.\\bin;C:\\Win' }, 'C:\\work', 'win32')
    expect(lowercase).toEqual({ path: 'C:\\work\\bin;C:\\Win' })

    const duplicate = envWithPathRelativeTo(
      { Path: '.\\stale', PATH: '.\\bin', OTHER: '1' },
      'C:\\work',
      'win32'
    )
    expect(duplicate).toEqual({ PATH: 'C:\\work\\bin', OTHER: '1' })
  })

  it('keeps POSIX lookup case-sensitive', () => {
    const posix = envWithPathRelativeTo(
      { Path: './untouched', PATH: './bin:/usr/bin' },
      '/work',
      'linux'
    )
    expect(posix).toEqual({ Path: './untouched', PATH: '/work/bin:/usr/bin' })
  })
})
