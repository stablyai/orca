import { expect, it } from 'vitest'
import { foldBotStatus, rankBotHomeStatus } from './bot-row-status'

it('keeps live work visible on a bot row when another chat recently failed', () => {
  const working = rankBotHomeStatus('active', { hasFailed: true, hasLiveWorking: true })
  expect(working).toBe('working')
  expect(foldBotStatus(working, false)).toBe('working')

  const monitoring = rankBotHomeStatus('active', { hasFailed: true, hasLiveMonitoring: true })
  expect(monitoring).toBe('monitoring')
  expect(foldBotStatus(monitoring, false)).toBe('working')

  // Terminal-title working heuristic also outranks a stale failure in another chat.
  expect(rankBotHomeStatus('working', { hasFailed: true })).toBe('working')

  // Permission still outranks both working and failure.
  expect(
    rankBotHomeStatus('active', { hasPermission: true, hasFailed: true, hasLiveWorking: true })
  ).toBe('permission')

  // Without live work, a failure folds to idle/paused on the row.
  const failedOnly = rankBotHomeStatus('active', { hasFailed: true })
  expect(failedOnly).toBe('active')
  expect(foldBotStatus(failedOnly, false)).toBe('active')
  expect(foldBotStatus(failedOnly, true)).toBe('inactive')
})

it('keeps a handoff working until the last worker finishes, with permission still first', () => {
  expect(foldBotStatus('done', false, true)).toBe('working')
  expect(foldBotStatus('permission', false, true)).toBe('permission')
  expect(foldBotStatus('done', false, false)).toBe('active')
  expect(foldBotStatus('done', true, true)).toBe('inactive')
})
