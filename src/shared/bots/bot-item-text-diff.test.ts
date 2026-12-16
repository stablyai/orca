import { expect, it } from 'vitest'
import { botItemTextDiff, foldBotItemTextDiff, type BotItemDiffRow } from './bot-item-text-diff'

const side = (rows: BotItemDiffRow[], other: 'add' | 'del') =>
  rows
    .flatMap((row) =>
      row.kind === 'gap' || row.kind === other ? [] : [row.segments.map((s) => s.text).join('')]
    )
    .join('\n')

it('keeps every character of both texts', () => {
  const from = 'intro\n\nThe cake is not ready yet, see https://a.test/1\nold line\r\nsame\n'
  const to = 'intro\nThe cake is ready, see https://a.test/2\nsame\n\nвсё готово\n'
  const rows = botItemTextDiff(from, to)
  expect(side(rows, 'add')).toBe(from)
  expect(side(rows, 'del')).toBe(to)
})

it('marks whole non-Latin words and folds the unchanged text around them', () => {
  const long = 'Мы взяли пледы, мяч и воздушного змея для детей. '.repeat(6)
  const rows = foldBotItemTextDiff(
    botItemTextDiff(`${long}Пирог остывает сейчас.`, `${long}Пирог испечён сейчас.`)
  )
  expect(rows.map((row) => (row.kind === 'gap' ? [] : row.segments.map((s) => s.kind)))).toEqual([
    ['gap', 'same', 'changed', 'same'],
    ['gap', 'same', 'changed', 'same']
  ])
  expect(
    rows.flatMap((row) =>
      row.kind === 'gap' ? [] : row.segments.filter((s) => s.kind === 'changed').map((s) => s.text)
    )
  ).toEqual(['остывает', 'испечён'])
})

it('folds a long unchanged line instead of dropping its end silently', () => {
  const line = 'blanket '.repeat(40)
  const [context] = foldBotItemTextDiff(botItemTextDiff(`${line}\nold`, `${line}\nnew`))
  expect(context?.kind === 'context' && context.segments.map((s) => s.kind)).toEqual([
    'same',
    'gap'
  ])
})

it('marks and folds text written without spaces', () => {
  const [removed, added] = botItemTextDiff('Orcaは設定を保存します。', 'Orcaは設定を削除します。')
  const changed = (row?: BotItemDiffRow) =>
    row && row.kind !== 'gap'
      ? row.segments.filter((s) => s.kind === 'changed').map((s) => s.text)
      : null
  expect([changed(removed), changed(added)]).toEqual([['保存'], ['削除']])

  const line = '設定を確認してください。'.repeat(30)
  const [context] = foldBotItemTextDiff(botItemTextDiff(`${line}\nold`, `${line}\nnew`))
  expect(context?.kind === 'context' && context.segments.map((s) => s.text.length)).toEqual([
    48, 312
  ])
})
