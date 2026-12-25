import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallQueuePool } from './runtime-rpc-call-queue'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('RuntimeRpcCallQueuePool', () => {
  it('admits interactive calls during preview saturation without exceeding the host budget', async () => {
    const pool = new RuntimeRpcCallQueuePool(2, 1, 1, 1)
    const gate = deferred()
    const started: string[] = []
    const calls = ['files.readPreview', 'bots.slack.state', 'agentSession.send'].map((method) =>
      pool.enqueue('host', method, () => {
        started.push(method)
        return gate.promise
      })
    )
    expect(started).toEqual(['files.readPreview', 'agentSession.send'])
    await expect(pool.enqueue('host', 'agentSession.history', async () => 'history')).resolves.toBe(
      'history'
    )
    await expect(
      pool.enqueue('host', 'bots.groups.read', () => gate.promise)
    ).rejects.toMatchObject({ scope: 'global' })
    gate.resolve()
    await Promise.all(calls)
    expect(started).toEqual(['files.readPreview', 'agentSession.send', 'bots.slack.state'])
  })

  it('keeps foreground RPCs unblocked while attachment uploadAppend calls saturate the selector', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    const gates = Array.from({ length: 9 }, deferred)
    const appends = gates.map((gate) =>
      pool.enqueue('env-1', 'agentSessionAttachment.uploadAppend', () => gate.promise)
    )

    await expect(pool.enqueue('env-1', 'session.tabs.list', async () => 'ok')).resolves.toBe('ok')

    for (const gate of gates) {
      gate.resolve()
    }
    await Promise.all(appends)
  })

  it.each([
    'session.tabs.activate',
    'session.tabs.list',
    'terminal.resolvePane',
    'agentSession.history'
  ])('starts %s while slow calls hold every foreground slot', async (method) => {
    const pool = new RuntimeRpcCallQueuePool()
    const gates = Array.from({ length: 9 }, deferred)
    const commits = gates.map((gate) => pool.enqueue('env-1', 'git.commit', () => gate.promise))
    let started = false
    const attach = pool.enqueue('env-1', method, async () => {
      started = true
    })
    const startedWhileHeld = started

    for (const gate of gates) {
      gate.resolve()
    }
    await Promise.all([...commits, attach])
    expect(startedWhileHeld).toBe(true)
  })

  it('keeps foreground RPCs unblocked while slow git network calls saturate their lane', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    const gates = Array.from({ length: 9 }, deferred)
    const pushes = gates.map((gate) => pool.enqueue('env-1', 'git.push', () => gate.promise))

    await expect(pool.enqueue('env-1', 'session.tabs.list', async () => 'ok')).resolves.toBe('ok')

    for (const gate of gates) {
      gate.resolve()
    }
    await Promise.all(pushes)
  })
})
