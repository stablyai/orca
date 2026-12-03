import { expect, it } from 'vitest'
import { BotUpdate } from '../rpc-contract/bots-lifecycle-params'
import { BotTidyUpSchema, botTidyUp, patchTidyUp } from './bot-tidy-up'

it('round-trips the upkeep agent across schedule edits and clears it to inherit again', () => {
  const agentSetup = { agent: 'codex', launch: { model: 'gpt-6-luna' } }
  const patch = (tidyUp: unknown) =>
    BotUpdate.parse({ botId: 'bot', updates: { tidyUp } }).updates.tidyUp!
  const inherited = botTidyUp({})
  expect(inherited).toEqual({ on: true, every: 'night' })

  const updated = patchTidyUp(inherited, patch({ agentSetup, every: 'week' }), 1)
  const paused = patchTidyUp(updated, patch({ on: false }), 2)
  const restored = botTidyUp({ tidyUp: BotTidyUpSchema.parse(JSON.parse(JSON.stringify(paused))) })
  expect(restored).toEqual({ on: false, every: 'week', agentSetup })
  expect(patchTidyUp(restored, patch({ on: true, agentSetup: null }), 3)).toEqual({
    on: true,
    every: 'week',
    since: 3
  })

  expect(
    botTidyUp({ tidyUp: BotTidyUpSchema.parse({ ...paused, agentSetup: { agent: 'future' } }) })
  ).toEqual({ on: false, every: 'week' })
})
