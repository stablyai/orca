import { describe, expect, it } from 'vitest'
import { botItemActivity } from './bot-item-activity'
import { makeTestBotItem } from './bot-item.test-fixture'
import type { BotItemEvent } from './bot-items'

const asked = (text: string): BotItemEvent => ({
  id: 'e1',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
  data: { text },
  at: 1
})
const answer: BotItemEvent = {
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Yes', answers: 'e1' },
  at: 2
}

function quoteOf(question: string): string | undefined {
  const entries = botItemActivity(makeTestBotItem(4), [asked(question), answer])
  const reply = entries.find((entry) => entry.kind === 'comment' && entry.event.id === 'e2')
  return reply?.kind === 'comment' ? reply.replyTo?.text : undefined
}

describe("the question line an owner's reply quotes", () => {
  it('drops Markdown marks', () => {
    expect(quoteOf('## Ship **today** or [wait](https://x.test/1)?\n\nMore below.')).toBe(
      'Ship today or wait?'
    )
  })

  it('keeps a ~ range and the underscores of a name', () => {
    expect(quoteOf('오전 9~11시에 `deploy_prod`를 실행할까요?')).toBe(
      '오전 9~11시에 deploy_prod를 실행할까요?'
    )
    expect(quoteOf('Rename user_id to account_id in ~/app?')).toBe(
      'Rename user_id to account_id in ~/app?'
    )
    expect(quoteOf('Merge `__init__` and pass `**kwargs`?')).toBe(
      'Merge __init__ and pass **kwargs?'
    )
  })
})
