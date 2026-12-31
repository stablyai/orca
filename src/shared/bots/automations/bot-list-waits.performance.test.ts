// PR #56354: A bot catalog refresh must use the grouped history without rescanning it per wait.
import { expect, it } from 'vitest'
import type { Automation } from '../../automations/automation-definition'
import type { AutomationRun } from '../../automations/history/automation-run'
import { listBotWaits } from './bot-list-waits'

it.each([100, 1_000])('uses run groups directly for %i bot waits', (count) => {
  type WaitRun = Pick<
    AutomationRun,
    'automationId' | 'createdAt' | 'scheduledFor' | 'status' | 'trigger'
  >
  let runIdReads = 0
  const target = { botId: 'bot', runsIn: 'chat', resultsTo: 'chat' } satisfies Automation['bot']
  const waits = Array.from({ length: count }, (_, index) => ({
    id: `wait-${index}`,
    name: `Wait ${index}`,
    once: { by: index },
    bot: target
  }))
  const history = new Map(
    waits.map((wait, index) => [
      wait.id,
      Array.from({ length: 10 }, (_, runIndex): WaitRun => ({
        get automationId() {
          runIdReads += 1
          return wait.id
        },
        createdAt: runIndex,
        scheduledFor: runIndex,
        trigger: runIndex === 9 ? 'scheduled' : 'manual',
        status: index % 2 === 0 ? 'skipped_precheck' : 'completed'
      }))
    ])
  )

  const listed = listBotWaits(waits.toReversed(), () => history)

  expect(listed).toEqual({
    bot: Array.from({ length: count / 2 }, (_, index) => ({
      label: `Wait ${2 * index}`,
      by: 2 * index
    }))
  })
  expect(runIdReads).toBe(0)
})
