import { describe, expect, it, vi } from 'vitest'
import { runPluginHookChain } from './plugin-hook-chain'

const payload = { agent: 'claude', workspaceId: 'ws-1', account: 'work' }

function chain(
  invoke: (key: string, payload: unknown, timeoutMs: number) => Promise<unknown>,
  failsClosed?: () => boolean
) {
  return runPluginHookChain({
    event: 'agent.account.resolve',
    payload,
    participants: ['pool'],
    invoke,
    log: () => {},
    now: () => 0,
    failsClosed,
    deadlineMs: 20
  })
}

describe('agent.account.resolve hook', () => {
  it('lets a plugin change only the account', async () => {
    const outcome = await chain(async () => ({
      decision: 'continue',
      payload: { ...payload, account: 'home', workspaceId: 'ws-2' }
    }))
    expect(outcome).toEqual({
      kind: 'continue',
      payload: { ...payload, account: 'home' }
    })
  })

  it('carries on with the saved account when the plugin outlasts the deadline', async () => {
    vi.useFakeTimers()
    try {
      const pending = chain(() => new Promise(() => {}))
      await vi.advanceTimersByTimeAsync(25)
      expect(await pending).toEqual({ kind: 'continue', payload })
    } finally {
      vi.useRealTimers()
    }
  })

  it('denies an invalid account change for a plugin that fails closed, and skips it otherwise', async () => {
    const bad = async () => ({
      decision: 'continue',
      payload: { ...payload, account: 'bad\u0007name' }
    })
    const denied = await chain(bad, () => true)
    expect(denied).toMatchObject({ kind: 'deny', pluginKey: 'pool' })
    expect(await chain(bad)).toEqual({ kind: 'continue', payload })
  })
})
