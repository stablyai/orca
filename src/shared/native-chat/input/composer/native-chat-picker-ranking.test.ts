import { describe, expect, it } from 'vitest'
import { nativeChatPromptMatchKey, nativeChatPromptRank } from './native-chat-picker-ranking'

const rank = (label: string, query: string) =>
  nativeChatPromptRank(nativeChatPromptMatchKey(label), query)

describe('nativeChatPromptRank', () => {
  it('matches a label typed without its case, accents or spaces', () => {
    expect(rank('Revisar mudanças', 'REVISARMUDANCAS')).toBe(0)
    expect(rank('Straße', 'STRASSE')).toBe(0)
    expect(rank('STRASSE prüfen', 'straße')).toBe(1)
    // Lowercasing turns a word-final Σ into ς and a medial one into σ.
    expect(rank('Κόσμος', 'ΚΟΣ')).toBe(1)
  })

  it('matches the label as its row shows it, without hidden characters', () => {
    expect(rank('Revi\u200Bsar\u202E', 'revisar')).toBe(0)
  })
})
