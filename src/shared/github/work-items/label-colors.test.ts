import { describe, expect, it } from 'vitest'
import { extractGitHubLabelData, normalizeGitHubLabelList } from './label-colors'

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
})
