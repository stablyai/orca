import { describe, expect, it } from 'vitest'
import { botCreateOfferText } from './bot-proposal'

describe('botCreateOfferText', () => {
  // `orca bot create --offer --purpose` passes the text through, often without a stop.
  it.each([
    ['Triage new relay issues', 'Triage new relay issues.'],
    ['分类新的中继问题', '分类新的中继问题。']
  ])('ends the purpose %s before the next sentence', (purpose, stopped) => {
    const offer = {
      botId: 'b1',
      offerId: 'o1',
      offeredAt: 0,
      proposal: { name: 'Triage', purpose }
    }
    expect(botCreateOfferText(offer, 'Ada')).toContain(`Triage: ${stopped} Create`)
  })
})
