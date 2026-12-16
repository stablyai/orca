import { expect, it } from 'vitest'
import { appendNativeChatQuote, formatNativeChatQuote } from '../quotes/native-chat-quote-selection'
import {
  isNativeChatCommandPosition,
  isNativeChatPickedSkillDraft,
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

it('normalizes line breaks, accepts bare /btw below a quote, and preserves direct commands', () => {
  expect(parseNativeChatSideChatDraft('> First\r\n> Second\r\n\r\n  /btw Why?\r\nMore')).toEqual({
    question: '> First\n> Second\n\nWhy?\nMore'
  })
  expect(parseNativeChatSideChatDraft('> First\u2028> Second\u2028\u2028/btw')).toEqual({
    question: '> First\n> Second'
  })
  expect(parseNativeChatSideChatDraft('  /side Why?  ')).toEqual({ question: 'Why?' })
  expect(parseNativeChatSideChatDraft('/btw')).toEqual({ question: '' })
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

it('associates picked skills with the command position, not later occurrences in the question', () => {
  const draft = '> excerpt\n\n/btw Explain /btw '
  expect(isNativeChatCommandPosition(draft, 11)).toBe(true)
  expect(isNativeChatCommandPosition(draft, 24)).toBe(false)
  expect(isNativeChatPickedSkillDraft('/btw', draft)).toBe(true)
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\n\n/bt Explain')).toBe(false)
})
