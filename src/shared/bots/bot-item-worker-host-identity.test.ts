import { expect, it } from 'vitest'
import { BotItemSchema } from './bot-item-schema'
import { makeTestBotItem } from './bot-item.test-fixture'
import { botItemWorkerRow } from './bot-item-link-rows'

it('preserves dispatch and host authority through parsing despite colliding display names', () => {
  const link = (ref: string, hostEnvironmentId?: unknown) => ({
    kind: 'dispatch',
    ref,
    latest: null,
    title: 'Same worker',
    state: 'working',
    host: 'Same computer name',
    hostEnvironmentId,
    startedAt: 1,
    settledAt: null,
    report: null,
    pr: null
  })
  const item = BotItemSchema.parse({
    ...makeTestBotItem(1),
    links: [
      link('ctx_old', 'env_old'),
      link('ctx_current', 'env_current'),
      link('ctx_invalid', ['env_current'])
    ]
  })
  const rows = item.links.flatMap((link) =>
    link.kind === 'dispatch' ? [botItemWorkerRow(link)] : []
  )
  expect(rows.map((row) => [row.dispatchId, row.hostId, row.host])).toEqual([
    ['ctx_old', 'runtime:env_old', 'remote'],
    ['ctx_current', 'runtime:env_current', 'remote'],
    ['ctx_invalid', 'Same computer name', undefined]
  ])
})
