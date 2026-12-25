import { describe, expect, it } from 'vitest'
import {
  extractGitHubLabelData,
  getGitHubLabelColor,
  mergeGitHubLabelColors,
  normalizeGitHubLabelList,
  resolveGitHubLabelColor
} from './label-colors'

describe('GitHub label color normalization', () => {
  it('extracts valid 6-digit hex colors, strips leading #, and skips invalid or missing colors', () => {
    expect(
      extractGitHubLabelData([
        { name: 'bug', color: 'd73a4a' },
        { name: 'priority:high', color: '#fbca04' },
        { name: 'invalid', color: 'not-hex' },
        { name: 'uncolored', color: null },
        { name: '' }
      ])
    ).toEqual({
      labels: ['bug', 'priority:high', 'invalid', 'uncolored'],
      labelColors: { bug: 'd73a4a', 'priority:high': 'fbca04' }
    })
  })

  it('omits labelColors when no labels carry a valid hex color', () => {
    expect(extractGitHubLabelData([{ name: 'docs' }, { name: 'chore', color: '' }])).toEqual({
      labels: ['docs', 'chore']
    })
  })

  it('normalizes mixed legacy string[] and structured label list items', () => {
    expect(
      normalizeGitHubLabelList([
        'legacy-label',
        { name: 'bug', color: '#d73a4a' },
        { name: 'docs', color: 'bad' }
      ])
    ).toEqual({
      labels: ['legacy-label', 'bug', 'docs'],
      labelColors: { bug: 'd73a4a' }
    })
  })

  it('handles Object.prototype property names like __proto__ and toString safely', () => {
    const extracted = extractGitHubLabelData([
      { name: '__proto__', color: 'd73a4a' },
      { name: 'toString', color: null },
      { name: 'constructor', color: '0075ca' }
    ])
    expect(extracted.labels).toEqual(['__proto__', 'toString', 'constructor'])
    expect(getGitHubLabelColor(extracted.labelColors, '__proto__')).toBe('d73a4a')
    expect(getGitHubLabelColor(extracted.labelColors, 'toString')).toBeUndefined()
    expect(getGitHubLabelColor(extracted.labelColors, 'constructor')).toBe('0075ca')
    expect(getGitHubLabelColor({}, '__proto__')).toBeUndefined()
    expect(getGitHubLabelColor({}, 'toString')).toBeUndefined()

    const merged = mergeGitHubLabelColors({ bug: 'd73a4a' }, extracted.labelColors)
    expect(getGitHubLabelColor(merged, '__proto__')).toBe('d73a4a')
    expect(getGitHubLabelColor(merged, 'bug')).toBe('d73a4a')
    expect(resolveGitHubLabelColor('__proto__', undefined, merged)).toBe('d73a4a')
    expect(resolveGitHubLabelColor('toString', merged)).toBeUndefined()
  })
})
