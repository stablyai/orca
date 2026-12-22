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
  expect(moved('노트북', '터미널')).toBe('“노트북”은 터미널로 이동')
  expect(moved('Claude', 'PR 3')).toBe('“Claude”은(는) PR 3(으)로 이동')
  expect(moved(undefined, '서버')).toBe('“”은(는) 서버로 이동')
  expect(moved('을(를) 정리', '{{name}}은(는)')).toBe('“을(를) 정리”는 {{name}}은(는)(으)로 이동')
})

it('selects from the raw Hangul ending without consuming value punctuation or rewriting input', async () => {
  const template = '<b>{{name}}</b>와(과) “{{name}}”이(가)'
  const { i18n, translate } = createOrcaI18n({
    englishResources: { paired: template },
    loadCatalog: () => Promise.resolve({ paired: template })
  })
  const paired = (name: string | number): string => translate('paired', '', { name })
  await i18n.changeLanguage('ko')

  const decomposed = '기본'.normalize('NFD')
  expect(paired(decomposed)).toBe(`<b>${decomposed}</b>과 “${decomposed}”이`)
  expect(paired('기본"')).toBe('<b>기본"</b>와(과) “기본"”이(가)')
  expect(paired(3)).toBe('<b>3</b>와(과) “3”이(가)')
  const query = `${'"'.repeat(1024)}가`
  expect(paired(query)).toBe(`<b>${query}</b>와 “${query}”가`)

  await i18n.changeLanguage('en')
  expect(paired('기본')).toBe('<b>기본</b>와(과) “기본”이(가)')
})
