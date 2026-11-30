import { describe, expect, it } from 'vitest'
import { contrastRatio, hexChannels } from './color-contrast'
import { solidMarkColors } from './mark-color'
import { REPO_COLORS } from '../repository/appearance/repo-badge-color'

describe('solidMarkColors', () => {
  it('keeps the letter at AA contrast for every palette color in both schemes', () => {
    for (const color of REPO_COLORS) {
      for (const scheme of ['light', 'dark'] as const) {
        const { background, foreground } = solidMarkColors(color, scheme)
        expect(
          contrastRatio(hexChannels(foreground), hexChannels(background)),
          `${color} on ${scheme}`
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
