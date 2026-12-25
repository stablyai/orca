import { describe, expect, it } from 'vitest'
import { resolveBrowserFamilyInput } from './browser-family-labels'

describe('resolveBrowserFamilyInput', () => {
  it.each([
    ['chrome', 'chrome'],
    ['  CHROME  ', 'chrome'],
    ['Google Chrome', 'chrome'],
    ['Google Chrome (chrome)', 'chrome'],
    ['Microsoft Edge', 'edge'],
    ['Brave (brave)', 'brave'],
    ['File', 'File'],
    ['unknown', 'unknown']
  ])('resolves %j to %j', (input, expected) => {
    expect(resolveBrowserFamilyInput(input)).toBe(expected)
  })
})
