import { describe, expect, it } from 'vitest'
import {
  pairedCleanupBudgetSeconds,
  pairedDictationFinishTimeoutMs
} from './dictation-finish-deadlines'

describe('pairedDictationFinishTimeoutMs', () => {
  it('adds the cleanup seconds a paired client says it will wait', () => {
    expect(pairedDictationFinishTimeoutMs(1, 60) - pairedDictationFinishTimeoutMs(1)).toBe(60_000)
  })
})

describe('pairedCleanupBudgetSeconds', () => {
  it('leaves the reply margin and drops a budget under one second', () => {
    expect(pairedCleanupBudgetSeconds(75_000, 20_000)).toBe(40)
    expect(pairedCleanupBudgetSeconds(75_000, 59_500)).toBe(0)
  })
})
