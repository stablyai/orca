import { describe, expect, it } from 'vitest'
import type { BotItemNoteView } from './bot-item-note'
import { botItemNoteLines } from './bot-item-note-lines'

const t = (_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(values?.[k] ?? ''))

const ITEM_A = { uid: 'item-a', number: 1, title: 'Rollout' }
const ITEM_B = { uid: 'item-b', number: 2, title: 'Cleanup' }
const IMG = { path: '/att/shot.png', name: 'shot.png', bytes: 2048 }

describe('botItemNoteLines askPreview', () => {
  it('prefers the structured ask entry over a later follow-up comment in the same run', () => {
    const note: BotItemNoteView = {
      noteId: 'w1',
      by: 'bot',
      entries: [
        {
          ...ITEM_A,
          status: 'needs_you',
          event: 'commented',
          text: 'Context',
          images: [IMG],
          question: { id: 'e2', text: '**Promote canary?**\nExtra prompt line' }
        },
        { ...ITEM_A, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' },
        {
          ...ITEM_A,
          status: 'needs_you',
          event: 'commented',
          text: 'Attached logs too.'
        }
      ]
    }
    const [line] = botItemNoteLines(note, t)
    expect(line?.kind === 'line' ? line.askPreview : null).toEqual({
      question: 'Promote canary?',
      images: [IMG]
    })
  })

  it('strips [Image #N] markers on prose asks and drops askPreview on multi-item ask lines', () => {
    const proseNote: BotItemNoteView = {
      noteId: 'w2',
      by: 'bot',
      entries: [
        {
          ...ITEM_A,
          status: 'needs_you',
          event: 'commented',
          text: '[Image #1]\nDoes this layout look right?',
          images: [IMG]
        },
        { ...ITEM_A, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
      ]
    }
    const [proseLine] = botItemNoteLines(proseNote, t)
    expect(proseLine?.kind === 'line' ? proseLine.askPreview : null).toEqual({
      question: 'Does this layout look right?',
      images: [IMG]
    })

    const multiNote: BotItemNoteView = {
      noteId: 'w3',
      by: 'bot',
      entries: [
        {
          ...ITEM_A,
          status: 'needs_you',
          event: 'commented',
          text: 'Q1',
          question: { id: 'e3', text: 'Q1' }
        },
        { ...ITEM_A, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' },
        {
          ...ITEM_B,
          status: 'needs_you',
          event: 'commented',
          text: 'Q2',
          question: { id: 'e4', text: 'Q2' }
        },
        { ...ITEM_B, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
      ]
    }
    const [multiLine] = botItemNoteLines(multiNote, t)
    expect(multiLine?.kind === 'line' ? multiLine.askPreview : null).toBeUndefined()
  })
})
