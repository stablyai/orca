import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  WINDOWS_SAFE_PATH_MAX_CHARS,
  WINDOWS_STATUS_NO_MEMORY_EXIT_CODE,
  boundWindowsPathEnv,
  firstWindowsPathKey,
  fitWindowsPathSegments,
  normalizeWindowsPathSegmentKey,
  windowsPathLength
} from './windows-path-budget'

function buildLongPath(targetLen: number, tail: readonly string[] = []): string {
  const parts = ['C:\\Windows\\System32']
  let index = 0
  while (parts.join(';').length < targetLen) {
    const seg = `C:\\NonExistentTool\\SubDir_${String(index++).padStart(4, '0')}_${'x'.repeat(60)}`
    parts.push(seg)
  }
  const joined = [...parts, ...tail].join(';')
  if (tail.length === 0 && joined.length > targetLen) {
    return joined.slice(0, targetLen)
  }
  return joined
}

describe('windows-path-budget', () => {
  it('keeps short PATH lists untouched and deduplicates case, quote, and slash variants', () => {
    const short = ['C:\\Windows\\System32', 'C:\\Tools\\Bin']
    expect(fitWindowsPathSegments(short)).toEqual(short)

    expect(
      fitWindowsPathSegments([
        '  "C:\\Tools\\Bin\\" ',
        'c:/tools/bin',
        'C:',
        'C:\\',
        'c:/',
        '\\',
        'C:\\Windows\\System32'
      ])
    ).toEqual(['"C:\\Tools\\Bin\\"', 'C:', 'C:\\', '\\', 'C:\\Windows\\System32'])
    expect(normalizeWindowsPathSegmentKey('C:')).toBe('c:')
    expect(normalizeWindowsPathSegmentKey('C:\\')).toBe('c:\\')
    expect(normalizeWindowsPathSegmentKey('\\')).toBe('\\')
  })

  it('selects and bounds the first ASCII-sorted PATH alias that Windows children inherit', () => {
    const longPath = buildLongPath(32_757)
    const env: Record<string, string | undefined> = {
      Path: 'C:\\Windows\\System32',
      PATH: longPath
    }
    expect(firstWindowsPathKey(env)).toBe('PATH')
    expect(windowsPathLength(env)).toBe(longPath.length)
    expect(boundWindowsPathEnv(env, { platform: 'win32' })).toBe(true)
    expect(env.PATH!.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
    expect(env.Path).toBe('C:\\Windows\\System32')
  })

  it('drops low-priority entries first and preserves SystemRoot entries even at the tail', () => {
    const lowA = `C:\\LowPriority\\a_${'a'.repeat(40)}`
    const lowB = `C:\\LowPriority\\b_${'b'.repeat(40)}`
    const keep = `C:\\Keep\\bin_${'k'.repeat(40)}`
    const lateSystem = 'C:\\Windows\\System32\\OpenSSH'
    const result = fitWindowsPathSegments([keep, lowA, lowB, lateSystem], {
      maxChars: 130,
      env: { SystemRoot: 'C:\\Windows' },
      lowPriorityKeys: new Set([
        normalizeWindowsPathSegmentKey(lowA),
        normalizeWindowsPathSegmentKey(lowB)
      ])
    })

    expect(result.join(';').length).toBeLessThanOrEqual(130)
    expect(result).toContain(keep)
    expect(result).toContain(lateSystem)
    expect(result).not.toContain(lowB)
  })

  it('trims non-system tail entries to stay within maxChars and drops a single oversized entry', () => {
    const segs = Array.from({ length: 10 }, (_, i) => `C:\\Tools\\d${i}_${'z'.repeat(20)}`)
    const fitted = fitWindowsPathSegments(segs, { maxChars: 90 })
    expect(fitted.join(';').length).toBeLessThanOrEqual(90)
    expect(fitted[0]).toBe(segs[0])
    expect(fitWindowsPathSegments([`C:\\${'a'.repeat(200)}`], { maxChars: 50 })).toEqual([])
  })

  it('fast-paths short PATHs and is a no-op outside win32', () => {
    const shortEnv = { Path: 'C:\\Windows\\System32;C:\\Tools' }
    expect(boundWindowsPathEnv(shortEnv, { platform: 'win32' })).toBe(false)
    expect(shortEnv.Path).toBe('C:\\Windows\\System32;C:\\Tools')

    const longPath = buildLongPath(32_757)
    const linuxEnv: Record<string, string | undefined> = { PATH: longPath }
    expect(boundWindowsPathEnv(linuxEnv, { platform: 'linux' })).toBe(false)
    expect(linuxEnv.PATH?.length).toBe(32_757)

    const winEnv: Record<string, string | undefined> = { Path: longPath }
    expect(boundWindowsPathEnv(winEnv, { platform: 'win32' })).toBe(true)
    expect(winEnv.Path!.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
  })

  describe.runIf(process.platform === 'win32')('real Windows child launch', () => {
    it('prevents 0xC0000017 when spawning a child with a 32,757-char PATH', () => {
      const longPath = buildLongPath(32_757)
      const baseEnv: Record<string, string | undefined> = {}
      for (const [key, value] of Object.entries(process.env)) {
        if (key.toLowerCase() !== 'path') {
          baseEnv[key] = value
        }
      }
      const rawEnv = { ...baseEnv, Path: longPath }
      const raw = spawnSync(process.execPath, ['--version'], { env: rawEnv, encoding: 'utf8' })
      // Bun's Windows spawnSync truncates 32-bit NTSTATUS exit codes to their low byte (0x17 = 23).
      const expectedRaw =
        'bun' in process.versions
          ? WINDOWS_STATUS_NO_MEMORY_EXIT_CODE & 0xff
          : WINDOWS_STATUS_NO_MEMORY_EXIT_CODE
      expect(raw.status).toBe(expectedRaw)

      const boundedEnv = { ...baseEnv, Path: longPath }
      expect(boundWindowsPathEnv(boundedEnv, { platform: 'win32' })).toBe(true)
      const bounded = spawnSync(process.execPath, ['--version'], {
        env: boundedEnv,
        encoding: 'utf8'
      })
      expect(bounded.status).toBe(0)
    })
  })
})
