import { expect, it } from 'vitest'
import { textOnlyLabelsCopiedFiles } from './native-chat-clipboard-event'

it('reads the name Finder shows for a copied file as its label, not prompt text', () => {
  // Finder hides a screenshot's extension and composes the accents its macOS path decomposes.
  expect(
    textOnlyLabelsCopiedFiles('Capture d’écran 2026-12-15 à 10.00.00', [
      '/Users/me/Desktop/Capture d’e\u0301cran 2026-12-15 a\u0300 10.00.00.png'
    ])
  ).toBe(true)
})
