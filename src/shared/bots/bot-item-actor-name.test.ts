import { describe, expect, it } from 'vitest'
import type { BotItem, BotItemEvent } from './bot-items'
import { botItemActorName } from './bot-item-actor-name'

const t = (_key: string, fallback: string) => fallback

const ITEM: BotItem = {
  uid: 'item-1',
  number: 1,
  owner: { botId: 'bot-1', name: 'Helper' },
  title: 'Release checklist',
  description: null,
  doneMeans: null,
  status: 'working',
  chat: { id: 'chat-1', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 1,
  lastEventId: 'e1',
  othersLastEventId: 'e1',
  snoozedUntil: null,
  lastActivityAt: 1_000,
  createdAt: 1_000,
  updatedAt: 1_000,
  closedAt: null
}

const ownerEvent = (person?: { accountId: string; name: string }): BotItemEvent => ({
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'owner', ...(person ? { person } : {}) },
  data: { text: 'Looks good.' },
  at: 2_000
})

describe('botItemActorName', () => {
  it('shows You for the signed-in viewer and the person name for others on paired hosts', () => {
    const dana = ownerEvent({ accountId: 'acct-dana', name: 'Dana Park' })
    expect(botItemActorName(dana, ITEM, t, undefined, 'acct-dana')).toBe('You')
    expect(botItemActorName(dana, ITEM, t, undefined, 'acct-sam')).toBe('Dana Park')
    expect(botItemActorName(dana, ITEM, t, undefined, null)).toBe('Dana Park')
  })

  it('keeps shareViewer attribution and old personless rows working as before', () => {
    const dana = ownerEvent({ accountId: 'acct-dana', name: 'Dana Park' })
    const legacyOwner = ownerEvent()
    const danaViewer = {
      shareViewer: {
        accountId: 'acct-dana',
        ownerName: 'Sam Rivera',
        teammates: [{ accountId: 'acct-dana', name: 'Dana Park' }]
      }
    }
    const quinnViewer = {
      shareViewer: {
        accountId: 'acct-quinn',
        ownerName: 'Sam Rivera',
        teammates: [
          { accountId: 'acct-dana', name: 'Dana Park' },
          { accountId: 'acct-quinn', name: 'Quinn Lee' }
        ]
      }
    }

    expect(botItemActorName(dana, ITEM, t, danaViewer, 'acct-other')).toBe('You')
    expect(botItemActorName(dana, ITEM, t, quinnViewer, 'acct-quinn')).toBe('Dana Park')
    expect(botItemActorName(legacyOwner, ITEM, t, quinnViewer, 'acct-quinn')).toBe('Sam Rivera')
    expect(botItemActorName(legacyOwner, ITEM, t, undefined, 'acct-sam')).toBe('You')
  })
})
