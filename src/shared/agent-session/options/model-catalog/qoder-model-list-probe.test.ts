import { expect, it } from 'vitest'
import { parseQoderModelList } from './qoder-model-list-probe'

// qoderclicn 1.1.103 --list-models: a `MODEL` header, then `key` or `Display Name (key)` rows.
const LISTED = [
  'MODEL',
  'auto',
  'Auto (auto)',
  'Fast (fast)',
  'Qwen4-Max',
  'Qwen3.8-Max (qwen3.8-max)',
  'Kimi-K2.8-Preview (kimi-k2.8-preview)',
  ''
].join('\n')

it('reads the bracketed key as the id and the display name as the label', () => {
  const models = parseQoderModelList(LISTED)
  expect(models[0]).toEqual({ id: 'auto', label: 'Auto' })
  expect(models.find((model) => model.id === 'qwen3.8-max')).toMatchObject({
    id: 'qwen3.8-max',
    label: 'Qwen3.8-Max'
  })
})

it('keeps a bare key row under its own id', () => {
  expect(parseQoderModelList(LISTED).find((model) => model.id === 'Qwen4-Max')).toEqual({
    id: 'Qwen4-Max',
    label: 'Qwen4 Max'
  })
})

it('returns nothing without the MODEL header, so login notices cannot become models', () => {
  expect(parseQoderModelList('Not logged in. Run `qodercli login` to authenticate.\n')).toEqual([])
})

it('skips the truncated key the CLI writes for an overlong id', () => {
  const models = parseQoderModelList(
    ['MODEL', 'Some Very Long Model (some-very-long-model-that-was-cut…)'].join('\n')
  )
  expect(models.map((model) => model.id)).toEqual([])
})
