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

it('prefers displaced user directories over low-priority seeds when refilling tail-removal slack', () => {
  const segments = ['C:/tools', 'x'.repeat(100), 'C:/user', 'C:/seed']
  const lowPriorityKeys = new Set(['C:/seed'].map(normalizeWindowsPathSegmentKey))
  expect(fitWindowsPathSegments(segments, { maxChars: 17, lowPriorityKeys })).toEqual([
    'C:/tools',
    'C:/user'
  ])
  expect(fitWindowsPathSegments(segments, { maxChars: 24, lowPriorityKeys })).toEqual([
    'C:/tools',
    'C:/user',
    'C:/seed'
  ])
  expect(
    fitWindowsPathSegments(['C:/tools', 'x'.repeat(100), 'C:/user'], { maxChars: 17 })
  ).toEqual(['C:/tools', 'C:/user'])
})

it('allows only a matching leading PTY launcher prefix within the final ceiling', () => {
  const base = `C:/user;${'x'.repeat(30_712)}`
  const path = `C:/Orca/bin;${base}`
  const options = { platform: 'win32' as const, pathPrefix: 'C:/Orca/bin' }
  const env = { PATH: path }
  expect(boundWindowsPathEnv(env, options)).toBe(false)
  expect(env.PATH).toBe(path)
  const other = { Path: `C:/other;${base}` }
  expect(boundWindowsPathEnv(other, options)).toBe(true)
  expect(other.Path.length).toBeLessThanOrEqual(30_720)
  const long = `C:/${'y'.repeat(1500)}`
  const oversized = { PATH: `${long};C:/Windows/System32;C:/Windows/${'x'.repeat(30_690)}` }
  expect(boundWindowsPathEnv(oversized, { ...options, pathPrefix: long })).toBe(true)
  expect(oversized.PATH).toBe('C:/Windows/System32')
})
