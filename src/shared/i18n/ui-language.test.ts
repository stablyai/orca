import { describe, expect, it } from 'vitest'
import { normalizeUiLanguage } from './ui-language'
import { SUPPORTED_UI_LOCALES } from './ui-locale'

describe('normalizeUiLanguage', () => {
  // A locale missing from the accepted set loads a saved choice as 'system', and the loader then persists that loss.
  it('keeps every supported UI locale as an explicit choice', () => {
    for (const locale of SUPPORTED_UI_LOCALES) {
      expect(normalizeUiLanguage(locale)).toBe(locale)
    }
  })
})
