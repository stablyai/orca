import { expect, it } from 'vitest'
import { parseNativeChatSideChatDraft } from './native-chat-side-chat-command'

it('carries a leading transcript quote into a side chat', () => {
  expect(parseNativeChatSideChatDraft('> First line\r\n> Second line\r\n\r\n/btw Why?')).toEqual({
    question: '> First line\r\n> Second line\n\nWhy?'
  })
})

it.each([
  '> An example: /btw Why?',
  '> /btw Why?',
  '> An example:\n/btw Why?',
  '> A quote\n\nOrdinary text\n\n/btw Why?'
])('keeps a non-command draft as text (%j)', (draft) => {
  expect(parseNativeChatSideChatDraft(draft)).toBeNull()
})
