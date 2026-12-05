import { expect, it } from 'vitest'
import {
  BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
  BOT_CREATE_OFFER_DESTINATION_LAUNCH_FRAME_KIND,
  type BotCreateOfferRecord
} from '../../bots/bot-proposal'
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

function block(
  head: string,
  truncated = false,
  kind: string = BOT_CREATE_OFFER_DESTINATION_FRAME_KIND
) {
  return {
    providerFrame: {
      provider: 'orca',
      kind,
      payload: { head, byteLength: head.length, digest: '', truncated }
    }
  }
}

it('reads a remote offer only from a whole, valid destination frame', () => {
  expect(nativeChatBotCardsOf(block(JSON.stringify(offer)))).toEqual([
    { kind: 'createOffer', value: offer }
  ])
  const withLaunch: BotCreateOfferRecord = {
    ...offer,
    proposal: {
      ...offer.proposal,
      agent: 'claude',
      launch: { model: 'sonnet', options: { effort: 'high' } }
    }
  }
  expect(
    nativeChatBotCardsOf(
      block(JSON.stringify(withLaunch), false, BOT_CREATE_OFFER_DESTINATION_LAUNCH_FRAME_KIND)
    )
  ).toEqual([{ kind: 'createOffer', value: withLaunch }])
  const sameHost = { ...offer, proposal: { name: 'Ledger', purpose: 'Reconcile the fixtures.' } }
  for (const bad of [
    block(JSON.stringify(offer), true),
    block('{'),
    block(JSON.stringify(sameHost))
  ]) {
    expect(nativeChatBotCardsOf(bad)).toEqual([])
  }
})
