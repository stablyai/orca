import { expect, it } from 'vitest'
import { addDictationAliases } from './dictation-dictionary'

it('adds distinct nonempty aliases as separate dictionary entries within a scope', () => {
  const terms = [{ term: 'GitHub', heardAs: '기타브' }]

  expect(addDictationAliases(terms, ' GitHub ', ' 기타브, 기터브, ,\r\n기타부, 기터브 ')).toEqual([
    { term: 'GitHub', heardAs: '기타브' },
    { term: 'GitHub', heardAs: '기터브' },
    { term: 'GitHub', heardAs: '기타부' }
  ])
})
