import { describe, expect, it } from 'vitest'
import {
  BOT_NEW_CHAT_MENTION_ID,
  botChatIdLabel,
  botMentionContext,
  botMentionLabel,
  botMentionToken,
  botMentionTokens
} from './bot-mention-context'

describe('bot mention new chat option', () => {
  it('round-trips the new chat mention token', () => {
    const token = botMentionToken({ id: 'reviewer-1', name: 'Reviewer' }, BOT_NEW_CHAT_MENTION_ID)
    expect(token).toBe('[Bot: Reviewer](bot-chat:reviewer-1/new)')
    expect(botMentionTokens(token)).toEqual([
      { id: 'reviewer-1', name: 'Reviewer', chatId: 'new' }
    ])
  })

  it('labels the new chat mention as New chat', () => {
    expect(botChatIdLabel(BOT_NEW_CHAT_MENTION_ID)).toBe('New chat')
    expect(botMentionLabel({ name: 'Reviewer', chatId: BOT_NEW_CHAT_MENTION_ID })).toBe(
      '@Reviewer › New chat'
    )
  })

  it('instructs the agent to use --chat new for a new chat pick', () => {
    const context = botMentionContext([
      {
        id: 'reviewer-1',
        name: 'Reviewer',
        purpose: 'Code review',
        chat: { id: BOT_NEW_CHAT_MENTION_ID, isNew: true }
      }
    ])
    expect(context).toContain('The user picked a new chat.')
    expect(context).toContain('orca orchestration send --to bot:Reviewer --chat new --type question|handoff')
    expect(context).not.toContain("can't take messages")
  })
})
