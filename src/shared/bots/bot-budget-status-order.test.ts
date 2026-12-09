import { expect, it } from 'vitest'
import type { BotDailyBudgetStatus } from './bot-daily-budget'
import { latestBotBudgetStatus } from './bot-budget-status-order'

it('keeps a newer policy when an older save reply arrives after a refresh', () => {
  const current: BotDailyBudgetStatus = {
    botId: 'bot',
    policy: {
      botId: 'bot',
      revision: 3,
      enabled: true,
      limitMicrousd: 25_000_000,
      timezone: 'America/Sao_Paulo'
    },
    reason: 'available',
    basis: 'estimated_api_equivalent_usd',
    usedMicrousd: 5_000_000,
    observedAt: 300,
    coverageStartedAt: 0,
    dayStartsAt: 0,
    resetsAt: 1000,
    unpricedEvents: 0,
    incompleteTurns: 0
  }
  const lateSave = {
    ...current,
    policy: {
      ...current.policy!,
      revision: 2,
      enabled: false,
      limitMicrousd: 10_000_000,
      timezone: 'UTC'
    },
    observedAt: 400
  }
  expect(latestBotBudgetStatus(current, lateSave)).toEqual(current)
  expect(latestBotBudgetStatus(current, { ...current, observedAt: 200, usedMicrousd: 0 })).toEqual(
    current
  )
  expect(
    latestBotBudgetStatus(current, { ...current, observedAt: 500, usedMicrousd: 6_000_000 })
      .usedMicrousd
  ).toBe(6_000_000)
})
