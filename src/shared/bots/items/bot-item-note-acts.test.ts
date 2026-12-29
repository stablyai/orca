import { describe, expect, it } from 'vitest'
import {
  NOTE_LINE_CHAT,
  NOTE_LINE_ITEMS,
  NOTE_LINE_LINK,
  splitNoteLineAround
} from './bot-item-note-acts'

describe('splitNoteLineAround', () => {
  it('keeps dollar replacement patterns literal when the link appears in the tail', () => {
    const linkName = "Fix $$ and $& and $` and $' in templates"
    const result = splitNoteLineAround(
      `${NOTE_LINE_ITEMS} linked to: ${NOTE_LINE_LINK}`,
      undefined,
      { name: linkName }
    )

    expect(result).toEqual({
      lead: '',
      tail: `linked to: ${linkName}`
    })
  })

  it('keeps dollar patterns literal when chat or link is replaced in tail or lead', () => {
    const chatName = "Team $$ and $& and $` and $'"
    const linkName = "PR $$ and $& and $` and $'"

    expect(
      splitNoteLineAround(`${NOTE_LINE_ITEMS} updated by ${NOTE_LINE_CHAT}`, {
        chatId: 'chat-1',
        name: chatName
      })
    ).toEqual({
      lead: '',
      tail: `updated by ${chatName}`
    })

    expect(
      splitNoteLineAround(
        `Linked ${NOTE_LINE_LINK} by ${NOTE_LINE_CHAT} to ${NOTE_LINE_ITEMS}`,
        { chatId: 'chat-1', name: 'Ops' },
        { name: linkName }
      )
    ).toEqual({
      lead: `Linked ${linkName} by`,
      chat: { chatId: 'chat-1', name: 'Ops', after: 'to' }
    })
  })

  it('keeps standard English link-before-items order unchanged', () => {
    const linkName = "Fix $$ and $& and $` and $' in templates"
    const result = splitNoteLineAround(
      `Linked ${NOTE_LINE_LINK} to ${NOTE_LINE_ITEMS}`,
      undefined,
      { name: linkName, dispatchId: 'dispatch-1' }
    )

    expect(result).toEqual({
      lead: 'Linked',
      link: { name: linkName, after: 'to', dispatchId: 'dispatch-1' }
    })
  })
})
