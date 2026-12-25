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

describe('agentMessagePreviewLine block marks', () => {
  it('drops the list or heading mark inside a quote', () => {
    expect(agentMessagePreviewLine('> - Tests pass on main')).toEqual({
      line: 'Tests pass on main',
      more: true
    })
    expect(agentMessagePreviewLine('> ## Result').line).toBe('Result')
    expect(agentMessagePreviewLine('> > 1. [x] Ship it').line).toBe('Ship it')
  })
})
