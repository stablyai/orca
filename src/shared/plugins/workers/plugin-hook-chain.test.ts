import { expect, it } from 'vitest'
import { runPluginHookChain } from './plugin-hook-chain'

it('passes a report-only event to every plugin even after one denies it', async () => {
  const seen: string[] = []
  const outcome = await runPluginHookChain({
    event: 'agent.tool.before',
    payload: { agent: 'codex', workspaceId: null, chatId: 'c', tool: 'read', input: null },
    participants: ['guard', 'audit'],
    invoke: (pluginKey, payload) => {
      seen.push(pluginKey)
      return Promise.resolve(
        pluginKey === 'guard'
          ? { decision: 'result', result: { deny: 'no' } }
          : { decision: 'continue', payload }
      )
    },
    log: () => undefined,
    now: () => 0,
    failsClosed: () => true,
    observeOnly: true
  })

  expect(seen).toEqual(['guard', 'audit'])
  expect(outcome.kind).toBe('continue')
})
