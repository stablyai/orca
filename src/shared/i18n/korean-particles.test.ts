import { expect, it } from 'vitest'
import { createOrcaI18n } from './orca-i18n-instance'

it('picks the particle that fits a Hangul value and leaves everything else as written', async () => {
  const { i18n, translate } = createOrcaI18n({
    englishResources: {},
    loadCatalog: () => Promise.resolve({ moved: '“{{name}}”은(는) {{place}}(으)로 이동' })
  })
  await i18n.changeLanguage('ko')
  const moved = (name: string | undefined, place: string): string =>
    translate('moved', '', { name, place })

  expect(moved('이 기기', '기본')).toBe('“이 기기”는 기본으로 이동')
  // A final ㄹ takes 로, not 으로.
  expect(moved('노트북', '터미널')).toBe('“노트북”은 터미널로 이동')
  // How Latin text and digits are read aloud is unknown, so both forms stay.
  expect(moved('Claude', 'PR 3')).toBe('“Claude”은(는) PR 3(으)로 이동')
  expect(moved(undefined, '서버')).toBe('“”은(는) 서버로 이동')
  // The user's own text is never edited.
  expect(moved('을(를) 정리', '{{name}}은(는)')).toBe('“을(를) 정리”는 {{name}}은(는)(으)로 이동')
})
