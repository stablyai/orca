import { describe, expect, it } from 'vitest'

import { detectAgentStatusFromTitle } from './agent-title-status'
import { clearWorkingIndicators } from './agent-title-working-indicators'

describe('clearWorkingIndicators', () => {
  it.each([
    ['Fix auth - \u{23F3} Working', 'Fix auth'],
    ['Fix auth - \u{23F3} Working ...', 'Fix auth'],
    ['Fix auth - \u{23F3} Working \u{B7}\u{B7}\u{B7} (feat/login)', 'Fix auth (feat/login)'],
    ['Fix auth - \u{2328}\u{FE0F} Running shell command', 'Fix auth'],
    ['Fix auth - \u{2328} Running shell command (main)', 'Fix auth (main)'],
    ['Fix auth - \u{1F9ED} Planning', 'Fix auth'],
    ['Fix auth - \u{1F4CB} Queued', 'Fix auth'],
    ['Done: running claude tests - \u{23F3} Working', 'Done: running claude tests'],
    ['\u{2726} - \u{23F3} Working', '']
  ])('clears Cursor working title %s to %s', (title, expected) => {
    expect(detectAgentStatusFromTitle(title)).toBe('working')
    const cleared = clearWorkingIndicators(title)
    expect(cleared).toBe(expected)
    expect(detectAgentStatusFromTitle(cleared)).not.toBe('working')
  })

  it.each([
    'Fix auth - \u{2753} Waiting for you',
    'Fix auth - \u{1F510} Waiting for confirmation',
    'Fix auth - \u{2705} Ready'
  ])('leaves non-working Cursor title %s unchanged', (title) => {
    expect(clearWorkingIndicators(title)).toBe(title)
  })

  it.each([
    ['Working | fix-bug | MCode', 'fix-bug | MCode'],
    ['Working | Working | fix-bug | MCode', 'fix-bug | MCode'],
    ['Working |   Working | fix-bug | MCode', 'fix-bug | MCode']
  ])('clears MCode working title %s to %s', (title, expected) => {
    expect(detectAgentStatusFromTitle(title)).toBe('working')
    const cleared = clearWorkingIndicators(title)
    expect(cleared).toBe(expected)
    expect(detectAgentStatusFromTitle(cleared)).not.toBe('working')
  })

  it.each(['Ready | fix-bug | MCode', 'Needs approval | fix-bug | MCode'])(
    'leaves non-working MCode title %s unchanged',
    (title) => {
      expect(clearWorkingIndicators(title)).toBe(title)
    }
  )
})
