import { describe, expect, it } from 'vitest'
import {
  prepareQuickOpenFiles,
  QuickOpenPathRanker,
  rankQuickOpenFiles
} from './quick-open-path-search'

describe('quick open exact filename ranking', () => {
  // Why: a greedy scan across ancestor folders let `config.json.example` outrank a deep `config.json`.
  it('ranks a deeply nested exact filename above a longer name at the root', () => {
    const exact = 'packages/checkout/src/features/payments/providers/stripe/config.json'
    const files = ['config.json.example', exact]
    expect(rankQuickOpenFiles('config.json', prepareQuickOpenFiles(files))[0]?.path).toBe(exact)
    const ranker = new QuickOpenPathRanker('config.json', 1)
    files.forEach((file) => ranker.consider(file))
    expect(ranker.result().paths).toEqual([exact])
  })
})
