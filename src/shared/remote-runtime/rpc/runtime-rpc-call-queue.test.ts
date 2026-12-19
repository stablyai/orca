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

  it.each([
    'files.readPreview',
    'files.readDocPreview',
    'files.readChatImage',
    'files.readTerminalArtifact',
    'files.readTerminalArtifactPreview'
  ])(
    'keeps foreground chat reads unblocked while %s saturates the bulk-read lane',
    async (method) => {
      const pool = new RuntimeRpcCallQueuePool()
      const gates = Array.from({ length: 9 }, deferred)
      const reads = gates.map((gate) => pool.enqueue('env-1', method, () => gate.promise))

      await expect(pool.enqueue('env-1', 'agentSession.history', async () => 'ok')).resolves.toBe(
        'ok'
      )

      for (const gate of gates) {
        gate.resolve()
      }
      await Promise.all(reads)
    }
  )

  it.each(['bots.slack.state', 'bots.discord.state', 'bots.linear.state', 'bots.github.state'])(
    'keeps foreground chat reads unblocked while external connector %s saturates the long-wait lane',
    async (method) => {
      const pool = new RuntimeRpcCallQueuePool()
      const gates = Array.from({ length: 9 }, deferred)
      const polls = gates.map((gate) => pool.enqueue('env-1', method, () => gate.promise))

      await expect(pool.enqueue('env-1', 'bots.groups.read', async () => 'ok')).resolves.toBe('ok')

      for (const gate of gates) {
        gate.resolve()
      }
      await Promise.all(polls)
    }
  )

  it.each(['files.pathsExist', 'files.hostPathsExist'])(
    'caps %s to background concurrency so foreground chat reads are never starved',
    async (method) => {
      const pool = new RuntimeRpcCallQueuePool()
      const gates = Array.from({ length: 9 }, deferred)
      let started = 0
      const probes = gates.map((gate) =>
        pool.enqueue('env-1', method, () => {
          started += 1
          return gate.promise
        })
      )

      expect(started).toBe(2)
      await expect(pool.enqueue('env-1', 'agentSession.history', async () => 'ok')).resolves.toBe(
        'ok'
      )

      for (const gate of gates) {
        gate.resolve()
      }
      await Promise.all(probes)
    }
  )
})
