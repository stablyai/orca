import { describe, expect, it } from 'vitest'
import { botChatOffersRename, botChatRenameCommit, botChatRenameSessionId } from './bot-chat-rename'

describe('bot chat rename', () => {
  it('writes the live session of a cleared lineage, else the chat itself', () => {
    expect(botChatRenameSessionId({ chatId: 'A', liveSessionId: 'B' })).toBe('B')
    expect(botChatRenameSessionId({ chatId: 'A' })).toBe('A')
  })

  it('reverts an empty or unchanged title and trims a new one', () => {
    expect(botChatRenameCommit('Plan', '   ')).toBeNull()
    expect(botChatRenameCommit('Plan', ' Plan ')).toBeNull()
    expect(botChatRenameCommit('Plan', '  Roadmap ')).toBe('Roadmap')
  })

  it('does not offer rename on a Home Chat', () => {
    expect(botChatOffersRename({ origin: 'home' })).toBe(false)
    expect(botChatOffersRename({ origin: 'side' })).toBe(true)
  })
})
