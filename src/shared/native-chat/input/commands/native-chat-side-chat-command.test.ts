import { expect, it } from 'vitest'
import {
  appendNativeChatQuote,
  formatNativeChatQuote,
  insertNativeChatQuote
} from '../quotes/native-chat-quote-selection'
import {
  nativeChatSideChatCommandToken,
  parseNativeChatSideChatDraft
} from './native-chat-side-chat-command'

it('parses /btw and /side after one or more Add to chat quotes', () => {
  const single = `${formatNativeChatQuote('First line\n\nSecond paragraph')}/btw Why is this cached?`
  expect(parseNativeChatSideChatDraft(single)).toEqual({
    question: '> First line\n>\n> Second paragraph\n\nWhy is this cached?'
  })
  expect(nativeChatSideChatCommandToken(single)).toBe('/btw')

  const twoQuotes = appendNativeChatQuote(
    formatNativeChatQuote('First excerpt'),
    formatNativeChatQuote('Second excerpt')
  )
  expect(parseNativeChatSideChatDraft(`${twoQuotes}/side How are these related?`)).toEqual({
    question: '> First excerpt\n\n> Second excerpt\n\nHow are these related?'
  })
  expect(nativeChatSideChatCommandToken(`${twoQuotes}/side How are these related?`)).toBe('/side')
})

it.each([
  ['> alpha\n>\n  > beta\n\n  /btw why?\n\n> gamma', '>alpha>>beta/btwwhy?>gamma'],
  ['\n    /side why?', '/sidewhy?']
])('still opens a side chat, losing no text, with a quote added anywhere in %j', (draft, typed) => {
  for (let caret = 0; caret <= draft.length; caret++) {
    const { text } = insertNativeChatQuote(draft, '> new\n\n', caret)
    expect(parseNativeChatSideChatDraft(text), `caret ${caret}`).not.toBeNull()
    expect(text.replace('> new', '').replace(/\s/g, ''), `caret ${caret}`).toBe(typed)
  }
})

it.each([
  '> An example: /btw Why?',
  '> /btw Why?',
  '> An example:\n/btw Why?',
  '> A quote\n\nOrdinary text\n\n/btw Why?',
  '    > Indented code\n\n/btw Why?',
  '> A quote\n\n    /btw Indented code',
  '> A quote\n\n\t/btw Tab-indented code',
  '> A quote\n\n/btw-ish'
])('keeps a non-command draft as text (%j)', (draft) => {
  expect(parseNativeChatSideChatDraft(draft)).toBeNull()
})
