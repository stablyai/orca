import { expect, it } from 'vitest'
import { engineDictationLanguage } from './dictation-language'

it('sends a regional variant only to a model that lists it', () => {
  const regional = { dictationLanguages: ['es', 'es-419', 'zh'] }
  const plain = { dictationLanguages: ['es', 'zh'] }
  expect(engineDictationLanguage(regional, 'es-419')).toBe('es-419')
  // A saved variant must not turn into auto-detect when the model changes.
  expect(engineDictationLanguage(plain, 'es-419')).toBe('es')
  expect(engineDictationLanguage(regional, 'zh-Hant')).toBe('zh')
})
