import { describe, expect, it } from 'vitest'
import { botChatOffersRename, botChatRenameCommit, botChatRenameSessionId } from './bot-chat-rename'
import { personHomeName } from './bot-home-of'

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

  it('saves the name as the host stores it, so a pasted newline is neither a new name nor a broken one', () => {
    expect(botChatRenameCommit('Plan', 'Road\nmap')).toBe('Road map')
    expect(botChatRenameCommit('Road map', 'Road\n map')).toBeNull()
    expect(botChatRenameCommit('Plan', 'x'.repeat(250))).toHaveLength(200)
  })

  it('compares the draft with the title captured when editing began', () => {
    // Another window renamed Plan to Roadmap mid-edit: the untouched draft must not overwrite it.
    expect(botChatRenameCommit('Plan', 'Plan')).toBeNull()
    expect(botChatRenameCommit('Plan', 'Plan b')).toBe('Plan b')
  })

  it('does not offer rename on a Home Chat', () => {
    expect(botChatOffersRename({ origin: 'home', title: 'Home Chat' })).toBe(false)
    expect(botChatOffersRename({ origin: 'side', title: 'Plan' })).toBe(true)
  })

  it('does not offer rename on a terminal-only automation run, which has no session to name', () => {
    const run = { automationId: 'a', runId: 'r' }
    expect(botChatOffersRename({ origin: 'automation', title: 'Nightly', run })).toBe(false)
    expect(botChatOffersRename({ origin: 'automation', title: 'Nightly' })).toBe(true)
  })

  it('hides rename on a person-named Home but keeps it on a made teammate Home', () => {
    expect(
      botChatOffersRename({ origin: 'side', homeOf: 'Ana', title: personHomeName('Ana') })
    ).toBe(false)
    expect(botChatOffersRename({ origin: 'side', homeOf: 'Ana', title: 'Ana planning' })).toBe(true)
  })
})
