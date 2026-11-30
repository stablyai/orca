// Perf contract for PR #53364: unaccepted New bot offer cards check whether the proposer dismissed
// them on every render, including unrelated bot-catalog updates. A WeakMap index keyed by the
// immutable offerAnswers array scans and decodes history once per array identity instead of once
// per mounted card per render.
import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import { withBotOfferAnswer, type BotOfferAnswer } from './bot-offer-answers'
import { botCreateOfferCardId, botCreateOfferState, type BotCreateOffer } from './bot-proposal'

const MOUNTED_CARDS = 25

function makeOffer(index: number): BotCreateOffer {
  return {
    botId: 'proposer',
    offerId: `open-offer-${index}`,
    offeredAt: 1000 + index,
    proposal: {
      name: `Suggested bot ${index}`,
      purpose: 'Handles a focused workflow.'
    }
  }
}

function makeCountedAnswers(count: number, onCardIdRead: () => void): BotOfferAnswer[] {
  return Array.from({ length: count }, (_, index) => {
    const cardId = agentJournalSubmissionKey(botCreateOfferCardId(`dismissed-offer-${index}`))
    const answer: BotOfferAnswer = { cardId, dismissed: true }
    return Object.defineProperty(answer, 'cardId', {
      enumerable: true,
      get: () => {
        onCardIdRead()
        return cardId
      }
    })
  })
}

describe('botCreateOfferState dismissed-offer lookup performance contract', () => {
  it('indexes immutable offerAnswers once across mounted cards and does zero reads on unrelated rerenders at N and 10N', () => {
    const cards = Array.from({ length: MOUNTED_CARDS }, (_, index) => makeOffer(index))
    const initialBots = [{ id: 'proposer', name: 'Home' }]
    const updatedBots = [
      { id: 'proposer', name: 'Home' },
      { id: 'other-bot', name: 'Edited elsewhere' }
    ]

    for (const historySize of [100, 1_000]) {
      let cardIdReads = 0
      const offerAnswers = makeCountedAnswers(historySize, () => {
        cardIdReads += 1
      })
      const proposer = { acceptedOffers: undefined, offerAnswers }

      // First render of all 25 mounted cards indexes the array once (N reads, not 25*N).
      for (const offer of cards) {
        const cardId = agentJournalSubmissionKey(botCreateOfferCardId(offer.offerId))
        expect(botCreateOfferState(offer, proposer, initialBots, cardId)).toEqual({ kind: 'open' })
      }
      expect(cardIdReads).toBe(historySize)

      // Unrelated catalog update keeps the same offerAnswers reference: zero history reads.
      const readsBeforeRerender = cardIdReads
      for (const offer of cards) {
        const cardId = agentJournalSubmissionKey(botCreateOfferCardId(offer.offerId))
        expect(botCreateOfferState(offer, proposer, updatedBots, cardId)).toEqual({ kind: 'open' })
      }
      expect(cardIdReads - readsBeforeRerender).toBe(0)

      // Immutable offerAnswers update invalidates the cached index immediately.
      const target = cards[0]!
      const targetCardId = agentJournalSubmissionKey(botCreateOfferCardId(target.offerId))
      const nextAnswers = withBotOfferAnswer(offerAnswers, {
        cardId: targetCardId,
        dismissed: true
      })
      expect(
        botCreateOfferState(
          target,
          { acceptedOffers: undefined, offerAnswers: nextAnswers },
          updatedBots,
          targetCardId
        )
      ).toEqual({ kind: 'dismissed' })
      expect(
        botCreateOfferState(
          cards[1]!,
          { acceptedOffers: undefined, offerAnswers: nextAnswers },
          updatedBots,
          agentJournalSubmissionKey(botCreateOfferCardId(cards[1]!.offerId))
        )
      ).toEqual({ kind: 'open' })
    }
  })
})
