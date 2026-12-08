import { expect, it } from 'vitest'
import { buildPaletteTabDocument } from './tab-document'
import { matchPaletteTabDocument, preparePaletteTabQuery } from './tab-match'

it('finds a filename with supplementary letters through a compact query', () => {
  const document = buildPaletteTabDocument({
    id: 'tab',
    title: '𠮷-田.txt',
    secondaryTexts: [],
    worktreeName: '',
    branch: '',
    repoName: ''
  })
  const query = preparePaletteTabQuery('𠮷田')!

  expect(matchPaletteTabDocument(document, query)?.titleRanges).toEqual([{ start: 0, end: 4 }])
})
