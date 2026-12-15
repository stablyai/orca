import { expect, it } from 'vitest'
import { formatNativeChatQuote } from '../quotes/native-chat-quote-selection'
import { parseNativeChatSideChatDraft } from './native-chat-side-chat-command'

it('parses /btw below an Add to chat quote and keeps the quote with the question', () => {
  const draft = `${formatNativeChatQuote('First line\nSecond line')}/btw Why is this cached?`
  expect(parseNativeChatSideChatDraft(draft)).toEqual({
    question: '> First line\n> Second line\n\nWhy is this cached?'
  })
})

it.each([
  ['/side why?', 'why?'],
  ['/btw why?\n\nmore detail', 'why?\n\nmore detail'],
  ['  /btw  spacing  ', 'spacing']
])('still parses the whole-message command form %j', (draft, question) => {
  expect(parseNativeChatSideChatDraft(draft)).toEqual({ question })
})

it.each([
  '> quoted only',
  '> quoted\n\njust a regular message',
  'normal text\n\n/btw why?',
  '/btw-ish text'
])('leaves other drafts alone: %j', (draft) => {
  expect(parseNativeChatSideChatDraft(draft)).toBeNull()
})

it('parses an empty side command below a quote as the quote alone', () => {
  expect(parseNativeChatSideChatDraft('> quoted\n\n/btw')).toEqual({ question: '> quoted' })
})
