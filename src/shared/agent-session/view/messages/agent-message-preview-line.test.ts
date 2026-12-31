import { describe, expect, it } from 'vitest'
import { agentMessagePreviewLine } from './agent-message-preview-line'

describe('agentMessagePreviewLine inline code spans', () => {
  it('keeps inline code text as written while dropping marks around it', () => {
    expect(agentMessagePreviewLine('Call `__init__` with **all** `*args` now').line).toBe(
      'Call __init__ with all *args now'
    )
    expect(agentMessagePreviewLine('Run `*x*` and `~~old~~` with **bold**').line).toBe(
      'Run *x* and ~~old~~ with bold'
    )
    expect(agentMessagePreviewLine('# **Done** `a__b__c` in `**kwargs`').line).toBe(
      'Done a__b__c in **kwargs'
    )
    expect(agentMessagePreviewLine('[`__init__`](https://example.com)').line).toBe('__init__')
  })

  it('drops single emphasis that touches a code span', () => {
    expect(agentMessagePreviewLine('*`a`* b').line).toBe('a b')
    expect(agentMessagePreviewLine('_`a`_ b').line).toBe('a b')
    expect(agentMessagePreviewLine('*Done `x`* go').line).toBe('Done x go')
  })
})

describe('agentMessagePreviewLine single emphasis', () => {
  it('drops marks around words ending in punctuation, not those of globs, calls or names', () => {
    expect(agentMessagePreviewLine('*All tests pass.*').line).toBe('All tests pass.')
    expect(agentMessagePreviewLine('_All tests pass._').line).toBe('All tests pass.')
    expect(agentMessagePreviewLine('*Done (twice)* and _why?_').line).toBe('Done (twice) and why?')
    expect(agentMessagePreviewLine('***完了。***').line).toBe('完了。')
    for (const text of [
      'Match *.ts,*.js and src/**/*.ts',
      'Delete *tmp in cache/*',
      'Call f(*args, *) then COUNT(*)',
      'Read _build and cache/_',
      'Deleted C:\\logs\\*app.*'
    ]) {
      expect(agentMessagePreviewLine(text).line).toBe(text)
    }
  })
})

describe('agentMessagePreviewLine clipping', () => {
  it('cuts a long line on a grapheme boundary without splitting a ZWJ emoji or flag', () => {
    expect(agentMessagePreviewLine(`${'a'.repeat(194)}👨‍👩‍👧‍👦 tail`).line).toBe(`${'a'.repeat(194)}…`)
    expect(agentMessagePreviewLine(`${'a'.repeat(198)}🇹🇷 tail`).line).toBe(`${'a'.repeat(198)}…`)
  })
})
