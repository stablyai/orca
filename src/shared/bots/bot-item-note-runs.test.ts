import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { BOT_ITEM_MAIL_SENDER } from './bot-item-mail-sender'
import { seededItemMailRow } from './bot-item-mail.test-fixture'
import type { BotItemNoteView } from './bot-item-note'
import { foldBotItemNotes } from './bot-item-note-runs'

const ITEM = { uid: 'item-1', number: 1, title: 'Release checklist' }

const noteRow = (id: string, note: BotItemNoteView): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1_000,
  blocks: [],
  botItemNote: note
})

const startRow = (id: string, dispatchId: string): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1_000,
  blocks: [{ type: 'text', text: 'Started worker' }],
  agentStart: true,
  agentStartDispatchId: dispatchId
})

describe('foldBotItemNotes', () => {
  it('hides legacy owner/teammate comments, owner moves, non-ask comments, and item mail while keeping agent status notes and asks', () => {
    const mail: NativeChatMessage = {
      id: 'mail-1',
      role: 'user',
      source: 'transcript',
      timestamp: 1_000,
      blocks: [{ type: 'text', text: 'Item updated' }],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'term_1',
          dispatchId: null,
          messages: [{ messageId: 'msg_item_e1', from: BOT_ITEM_MAIL_SENDER, runId: 'run-1' }]
        }
      }
    }
    const oldOwnerComment = noteRow('owner-comment', {
      noteId: 'm1',
      by: 'owner',
      entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Ship after tests.' }]
    })
    const oldOwnerMove = noteRow('owner-move', {
      noteId: 'm2',
      by: 'owner',
      entries: [{ ...ITEM, status: 'working', event: 'status', from: 'needs_you', to: 'working' }]
    })
    const botCommentOnly = noteRow('bot-comment', {
      noteId: 'w0',
      by: 'bot',
      entries: [{ ...ITEM, status: 'working', event: 'commented', text: 'Investigating now.' }]
    })
    const otherChatMove = noteRow('other-chat-move', {
      noteId: 'm3',
      by: { kind: 'chat', chatId: 'sibling-1', title: 'Side chat' },
      entries: [{ ...ITEM, status: 'working', event: 'status', from: 'planned', to: 'working' }]
    })
    const botStatus = noteRow('bot-status', {
      noteId: 'w1',
      by: 'bot',
      entries: [{ ...ITEM, status: 'done', event: 'status', from: 'working', to: 'done' }]
    })
    const structuredAsk = noteRow('ask-structured', {
      noteId: 'w2',
      by: 'bot',
      entries: [
        {
          ...ITEM,
          status: 'needs_you',
          event: 'commented',
          text: 'Ship today?',
          question: { id: 'e2', text: 'Ship today?' }
        },
        { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
      ]
    })
    const legacyAsk = noteRow('ask-legacy', {
      noteId: 'w3',
      by: 'other-chat',
      entries: [
        { ...ITEM, status: 'needs_you', event: 'commented', text: 'Hold release?' },
        { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
      ]
    })

    const rows = foldBotItemNotes([
      mail,
      oldOwnerComment,
      oldOwnerMove,
      botCommentOnly,
      otherChatMove,
      botStatus,
      structuredAsk,
      legacyAsk
    ])

    expect(rows[0]).toMatchObject({ id: 'mail-1', blocks: [], botItemNote: undefined })
    expect(rows[1]).toMatchObject({ id: 'owner-comment', blocks: [], botItemNote: undefined })
    expect(rows[2]).toMatchObject({ id: 'owner-move', blocks: [], botItemNote: undefined })
    expect(rows[3]).toMatchObject({ id: 'bot-comment', blocks: [], botItemNote: undefined })
    expect(rows[4]).toMatchObject({ id: 'other-chat-move', blocks: [], botItemNote: undefined })
    expect(rows[5]).toBe(botStatus)
    expect(rows[6]).toBe(structuredAsk)
    expect(rows[7]).toBe(legacyAsk)
  })

  it('joins worker dispatch links onto their Started rows across agent status notes before hiding the link note', () => {
    const start = startRow('start-1', 'disp-42')
    const created = noteRow('created', {
      noteId: 'w1',
      by: 'bot',
      entries: [{ ...ITEM, status: 'working', event: 'made' }]
    })
    const link = noteRow('link-1', {
      noteId: 'w2',
      by: 'bot',
      entries: [{ ...ITEM, status: 'working', event: 'linked', refs: ['dispatch:disp-42'] }]
    })

    const rows = foldBotItemNotes([start, created, link])

    expect(rows[0]?.agentStartItems).toEqual([{ ...ITEM, status: 'working' }])
    expect(rows[1]).toBe(created)
    expect(rows[2]).toMatchObject({ id: 'link-1', blocks: [], botItemNote: undefined })
  })

  it('keeps item mail only where it opened its turn and says who woke the bot', () => {
    const answered = [
      {
        items: [ITEM],
        wake: { by: 'owner' as const, kind: 'answered' as const },
        ownerSourced: true as const
      }
    ]
    const opener = seededItemMailRow('opener', answered)
    const steered = seededItemMailRow('steered', answered)
    const unplaced = seededItemMailRow('unplaced', answered)
    const queued = seededItemMailRow('queued', answered, { queued: true })
    const byABot = seededItemMailRow('by-a-bot', [{ items: [ITEM] }])
    const rows = [opener, steered, unplaced, queued, byABot]

    const shown = foldBotItemNotes(rows, ['opener', 'opener', undefined, 'queued', 'by-a-bot'])
    expect(shown.map((row) => row.blocks.length > 0)).toEqual([true, false, false, false, false])
    expect(shown[0]).toBe(opener)

    expect(foldBotItemNotes(rows).every((row) => row.blocks.length === 0)).toBe(true)
  })
})
