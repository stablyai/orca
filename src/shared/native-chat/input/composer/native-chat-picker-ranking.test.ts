import { describe, expect, it } from 'vitest'
import { nativeChatPromptMatchKey, nativeChatPromptRank } from './native-chat-picker-ranking'

describe('nativeChatPromptRank', () => {
  it('matches a label typed without its case, accents or spaces', () => {
    const rank = (label: string, query: string) =>
      nativeChatPromptRank(nativeChatPromptMatchKey(label), query)
    expect(rank('Revisar mudanças', 'REVISARMUDANCAS')).toBe(0)
    expect(rank('Straße', 'STRASSE')).toBe(0)
    expect(rank('STRASSE prüfen', 'straße')).toBe(1)
  })
})
