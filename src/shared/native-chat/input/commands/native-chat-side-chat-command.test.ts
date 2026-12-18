import { expect, it } from 'vitest'
import { appendNativeChatQuote, formatNativeChatQuote } from '../quotes/native-chat-quote-selection'
import {
  isNativeChatCommandPosition,
  isNativeChatPickedSkillDraft,
  nativeChatCommandTokenPosition,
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

it('treats leading-whitespace picks as command position and retains their skill origin', () => {
  expect(isNativeChatCommandPosition(' /resume ', 1)).toBe(true)
  expect(isNativeChatCommandPosition(' /usage ', 1)).toBe(true)
  expect(isNativeChatCommandPosition(' /fork ', 1)).toBe(true)
  expect(isNativeChatCommandPosition('\n  /resume ', 3)).toBe(true)
  expect(isNativeChatCommandPosition('hello /resume ', 6)).toBe(false)
  expect(isNativeChatCommandPosition('/btw Explain /btw ', 13)).toBe(false)
  expect(isNativeChatPickedSkillDraft('/resume', ' /resume ')).toBe(true)
  expect(isNativeChatPickedSkillDraft('/fork', '  /fork extra')).toBe(true)
  expect(isNativeChatPickedSkillDraft('/resume', 'hello /resume')).toBe(false)
  expect(nativeChatCommandTokenPosition(' /fork ')).toEqual({ token: '/fork', tokenStart: 1 })
})

it('preserves quote-prefixed /btw and /side skill origin across blank-separator edits', () => {
  expect(isNativeChatCommandPosition('> excerpt\n/btw ', 10)).toBe(true)
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\n/btw Explain')).toBe(true)
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\n   \n/btw Explain')).toBe(true)
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\ntemp\n/btw Explain')).toBe(true)
  expect(isNativeChatPickedSkillDraft('/side', '> excerpt\n/side Explain')).toBe(true)
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\n\nExplain /btw')).toBe(false)
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\n\n    /btw Explain')).toBe(false)
  expect(isNativeChatPickedSkillDraft('/btw', '> /btw')).toBe(false)
  // A different side-chat command typed at command position above a picked skill overrides it.
  expect(isNativeChatPickedSkillDraft('/btw', '> excerpt\n\n/side real question\n/btw ')).toBe(
    false
  )
  expect(isNativeChatPickedSkillDraft('/side', '> excerpt\n\n/btw real question\n/side ')).toBe(
    false
  )
})

it('keeps incremental quote-prefix parsing exact across prose, extended quotes, and separator edits', () => {
  const quote = '> Line one\n> Line two\n\n'
  expect(parseNativeChatSideChatDraft(`${quote}H`)).toBeNull()
  expect(parseNativeChatSideChatDraft(`${quote}Hello world`)).toBeNull()
  expect(parseNativeChatSideChatDraft(`${quote}> Line three\n\n/btw Why?`)).toEqual({
    question: '> Line one\n> Line two\n\n> Line three\n\nWhy?'
  })
  expect(parseNativeChatSideChatDraft('> Line one\n> Line two\n/btw Why?')).toBeNull()
  expect(parseNativeChatSideChatDraft(`${quote}/btw Why?`)).toEqual({
    question: '> Line one\n> Line two\n\nWhy?'
  })
  expect(parseNativeChatSideChatDraft('> Bare CR\r\r/btw Why?')).toEqual({
    question: '> Bare CR\n\nWhy?'
  })
  expect(parseNativeChatSideChatDraft('> Bare CR\r\n/btw Why?')).toBeNull()
})
