import { expect, it } from 'vitest'
import {
  cursorUsageSharesOnePool,
  includedPercents,
  isCursorIncludedQuotaFailure,
  isIncludedQuotaExhausted,
  logoutAccount,
  removeAccount,
  reorderAccounts,
  retryAfterQuotaFailure,
  selectConsumingAccount,
  soonestResetAt,
  type CursorConsumptionAccount
} from './cursor-consumption'

function account(
  id: string,
  extras: Partial<CursorConsumptionAccount> = {}
): CursorConsumptionAccount {
  return { id, hasSession: true, includedExhausted: false, sharedPool: false, ...extras }
}

const designExample = {
  status: 'ok',
  buckets: [
    { name: 'Cursor Models', usedPercent: 90 },
    { name: 'Other Models', usedPercent: 100 },
    { name: 'On-demand', usedPercent: 100 }
  ],
  monthly: { usedPercent: 92 }
}

it('spends the first account from the top that still has included allowance', () => {
  expect(isIncludedQuotaExhausted(designExample)).toBe(false)
  expect(includedPercents(designExample)).toEqual([90, 100, 92])
  const accounts = [
    account('a', { includedExhausted: true }),
    account('b'),
    account('c', { hasSession: false })
  ]
  expect(selectConsumingAccount(accounts)).toBe('b')
  expect(reorderAccounts(accounts, ['c', 'b', 'a']).map((item) => item.id)).toEqual(['c', 'b', 'a'])
  expect(selectConsumingAccount(reorderAccounts(accounts, ['b', 'a', 'c']))).toBe('b')
})

it('retries a quota failure once on the next account, then moves on without another retry', () => {
  const accounts = [account('a'), account('b'), account('c')]
  const first = retryAfterQuotaFailure(accounts, 'a', false)
  expect(first.retry).toBe(true)
  expect(first.nextId).toBe('b')
  const second = retryAfterQuotaFailure(first.accounts, 'b', true)
  expect(second.retry).toBe(false)
  expect(second.nextId).toBe('c')
  expect(retryAfterQuotaFailure(second.accounts, 'c', false).nextId).toBe(null)
})

it('does not rotate a login that shares one enterprise pool', () => {
  expect(cursorUsageSharesOnePool({ teamUsage: { plan: { used: 1 } } })).toBe(true)
  expect(
    cursorUsageSharesOnePool({
      teamUsage: { onDemand: { used: 1 } },
      individualUsage: { plan: { used: 1 } }
    })
  ).toBe(false)
  const shared = [account('a', { sharedPool: true }), account('b', { sharedPool: true })]
  expect(retryAfterQuotaFailure(shared, 'a', false)).toEqual({
    accounts: shared,
    retry: false,
    nextId: 'a'
  })
})

it('skips an exhausted personal login and does not rotate away from a shared one', () => {
  const personalThenShared = [
    account('a', { includedExhausted: true }),
    account('b', { sharedPool: true })
  ]
  expect(selectConsumingAccount(personalThenShared)).toBe('b')
  expect(retryAfterQuotaFailure(personalThenShared, 'a', false)).toMatchObject({
    retry: true,
    nextId: 'b'
  })
  const sharedThenPersonal = [account('a', { sharedPool: true }), account('b')]
  expect(selectConsumingAccount(sharedThenPersonal)).toBe('a')
  expect(retryAfterQuotaFailure(sharedThenPersonal, 'a', false)).toMatchObject({
    retry: false,
    nextId: 'a'
  })
  expect(retryAfterQuotaFailure(personalThenShared, null, false)).toMatchObject({
    retry: false,
    nextId: 'b'
  })
})

it('keeps a logged-out card and drops a removed account', () => {
  const accounts = [account('a'), account('b')]
  expect(logoutAccount(accounts, 'a').map((item) => [item.id, item.hasSession])).toEqual([
    ['a', false],
    ['b', true]
  ])
  expect(selectConsumingAccount(logoutAccount(accounts, 'a'))).toBe('b')
  expect(removeAccount(accounts, 'a').map((item) => item.id)).toEqual(['b'])
})

it('does not treat a failed reading, an empty reading, or on-demand spend as exhaustion', () => {
  expect(isIncludedQuotaExhausted({ status: 'error', error: 'offline' })).toBe(false)
  expect(isIncludedQuotaExhausted({ status: 'ok', buckets: [], monthly: null })).toBe(false)
  expect(
    isIncludedQuotaExhausted({
      status: 'ok',
      buckets: [{ name: 'On-demand', usedPercent: 100 }]
    })
  ).toBe(false)
})

it('treats only a team pool without per-login usage as one shared wallet', () => {
  expect(cursorUsageSharesOnePool({ teamUsage: [{ used: 1 }] })).toBe(false)
  expect(cursorUsageSharesOnePool(null)).toBe(false)
  expect(
    cursorUsageSharesOnePool({
      teamUsage: { plan: { used: 1 } },
      individualUsage: { plan: null, onDemand: null }
    })
  ).toBe(true)
})

it('leaves the list alone when logout or remove names an account that is not there', () => {
  const accounts = [account('a')]
  expect(logoutAccount(accounts, 'missing')).toEqual(accounts)
  expect(removeAccount(accounts, 'missing')).toEqual(accounts)
})

it('recognizes a quota refusal only at the start of the chunk', () => {
  expect(isCursorIncludedQuotaFailure('You have hit your usage limit')).toBe(true)
  expect(isCursorIncludedQuotaFailure('usage limit exceeded for this model')).toBe(true)
  expect(isCursorIncludedQuotaFailure('The notes say you have hit your usage limit')).toBe(false)
  expect(isCursorIncludedQuotaFailure('Upgrade your plan to continue')).toBe(false)
  expect(isCursorIncludedQuotaFailure('You have a limit on retries')).toBe(false)
})

it('picks the nearest reset that is still ahead', () => {
  expect(soonestResetAt([20, 50, 5], 10)).toBe(20)
  expect(soonestResetAt([null, undefined], 10)).toBe(null)
})
