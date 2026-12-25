import { expect, it } from 'vitest'
import {
  BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
  type BotCreateOfferRecord
} from '../../bots/create/bot-proposal'
import { nativeChatBotCardsOf } from './native-chat-bot-card-kind'

const offer: BotCreateOfferRecord = {
  botId: 'source',
  offerId: 'offer',
  offeredAt: 1,
  proposal: {
    name: 'Ledger',
    purpose: 'Reconcile the fixtures.',
    destination: {
      version: 1,
      installationId: 'a2222222-b222-4222-8222-222222222222',
      label: 'Studio server'
    }
  }
}

function block(head: string, truncated = false) {
  return {
    providerFrame: {
      provider: 'orca',
      kind: BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
      payload: { head, byteLength: head.length, digest: '', truncated }
    }
  }
}

it('reads a remote offer only from a whole, valid destination frame', () => {
  expect(nativeChatBotCardsOf(block(JSON.stringify(offer)))).toEqual([
    { kind: 'createOffer', value: offer }
  ])
  const sameHost = { ...offer, proposal: { name: 'Ledger', purpose: 'Reconcile the fixtures.' } }
  for (const bad of [
    block(JSON.stringify(offer), true),
    block('{'),
    block(JSON.stringify(sameHost))
  ]) {
    expect(nativeChatBotCardsOf(bad)).toEqual([])
  }
})
