import { expect, it } from 'vitest'
import { formatBotBudgetUsd, parseBotBudgetUsd } from './bot-budget-calendar'

it('round-trips exact USD drafts at the supported micro-USD boundary', () => {
  expect(formatBotBudgetUsd(9_007_199_254_740_991)).toBe('9007199254.740991')
  expect(parseBotBudgetUsd(formatBotBudgetUsd(9_007_199_254_740_991))).toBe(9_007_199_254_740_991)
  expect(formatBotBudgetUsd(1)).toBe('0.000001')
  expect(parseBotBudgetUsd(formatBotBudgetUsd(999_999))).toBe(999_999)
  expect(formatBotBudgetUsd(1_000_000)).toBe('1')
})
