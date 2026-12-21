import { expect, it } from 'vitest'
import {
  boundWindowsPathEnv,
  fitWindowsPathSegments,
  normalizeWindowsPathSegmentKey
} from './windows-path-budget'

it('bounds every Windows PATH alias without changing the source or losing system directories', () => {
  const source = {
    PATH: 'C:\\Windows\\System32',
    Path: [
      'C:\\managed',
      ...Array.from({ length: 400 }, (_, i) => `C:\\tools\\${i}\\${'x'.repeat(80)}`),
      'C:\\Windows\\System32'
    ].join(';')
  }
  const env = { ...source }

  expect(boundWindowsPathEnv(env, { platform: 'win32' })).toBe(true)
  expect(source.Path.length).toBeGreaterThan(32_767)
  expect(env.Path.length).toBeLessThanOrEqual(30_720)
  expect(env.Path.split(';')[0]).toBe('C:\\managed')
  expect(env.Path.split(';').at(-1)).toBe('C:\\Windows\\System32')
  expect(env.PATH).toBe('C:\\Windows\\System32')
})

it('deduplicates Windows spellings without merging drive-relative and root entries', () => {
  expect(
    fitWindowsPathSegments(['C:', 'C:\\', '\\', '"C:/Tools/"', 'c:\\tools'], { maxChars: 25 })
  ).toEqual(['C:', 'C:\\', '\\', '"C:/Tools/"'])
  expect(
    fitWindowsPathSegments(['C:\\seed', 'C:\\agent', 'C:\\Windows'], {
      maxChars: 19,
      lowPriorityKeys: new Set(['c:\\seed'])
    })
  ).toEqual(['C:\\agent', 'C:\\Windows'])
})

it('leaves short Windows and non-Windows environments byte-for-byte unchanged', () => {
  const env = { Path: '"C:/Tools/";c:\\tools' }
  expect(boundWindowsPathEnv(env, { platform: 'win32' })).toBe(false)
  expect(env.Path).toBe('"C:/Tools/";c:\\tools')
  const posix = { PATH: '/tools/'.repeat(5_000) }
  expect(boundWindowsPathEnv(posix, { platform: 'linux' })).toBe(false)
  expect(posix.PATH).toBe('/tools/'.repeat(5_000))
})

it('fits omitted low priority entries back into tail-removal slack in their original order', () => {
  const segments = ['C:/tools', 'x'.repeat(100), 'C:/one', 'C:/two']
  const lowPriorityKeys = new Set(['C:/one', 'C:/two'].map(normalizeWindowsPathSegmentKey))
  expect(fitWindowsPathSegments(segments, { maxChars: 22, lowPriorityKeys })).toEqual([
    'C:/tools',
    'C:/one',
    'C:/two'
  ])
  expect(fitWindowsPathSegments(segments, { maxChars: 17, lowPriorityKeys })).toEqual([
    'C:/tools',
    'C:/one'
  ])
})

it('allows only a matching leading PTY launcher prefix within the final ceiling', () => {
  const base = `C:/user;${'x'.repeat(30_712)}`
  const path = `C:/Orca/bin;${base}`
  const options = { platform: 'win32' as const, pathPrefix: 'C:/Orca/bin' }
  const env = { PATH: path }
  expect(boundWindowsPathEnv(env, options)).toBe(false)
  expect(env.PATH).toBe(path)
  const plain = { ...env }
  expect(boundWindowsPathEnv(plain, { platform: 'win32' })).toBe(true)
  expect(plain.PATH.length).toBeLessThanOrEqual(30_720)
  const other = { Path: `C:/other;${base}` }
  expect(boundWindowsPathEnv(other, options)).toBe(true)
  expect(other.Path.length).toBeLessThanOrEqual(30_720)
  const long = `C:/${'y'.repeat(1500)}`
  const oversized = { PATH: `${long};${base}` }
  expect(boundWindowsPathEnv(oversized, { ...options, pathPrefix: long })).toBe(true)
  expect(oversized.PATH.length).toBeLessThanOrEqual(31_744)
})
