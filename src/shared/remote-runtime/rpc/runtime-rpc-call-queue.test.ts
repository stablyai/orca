import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallQueuePool } from './runtime-rpc-call-queue'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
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

  it('queues non-chunked file and artifact previews in the bulk-read lane without blocking foreground or long-wait RPCs', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    const bulkGates = Array.from({ length: 8 }, deferred)
    const blockingBulk = bulkGates.map((gate) =>
      pool.enqueue('env-1', 'files.readChunk', () => gate.promise)
    )
    const startedPreviews: string[] = []
    const previewMethods = [
      'files.readPreview',
      'files.readDocPreview',
      'files.readChatImage',
      'files.readTerminalArtifact',
      'files.readTerminalArtifactPreview'
    ]
    const previews = previewMethods.map((method) =>
      pool.enqueue('env-1', method, async () => {
        startedPreviews.push(method)
      })
    )
    let foregroundDone = false
    let longWaitDone = false
    const foreground = pool.enqueue('env-1', 'agentSession.history', async () => {
      foregroundDone = true
      return 'ok'
    })
    const longWait = pool.enqueue('env-1', 'git.push', async () => {
      longWaitDone = true
      return 'ok'
    })

    try {
      await flushMicrotasks()
      expect(startedPreviews).toEqual([])
      expect(foregroundDone).toBe(true)
      expect(longWaitDone).toBe(true)
    } finally {
      for (const gate of bulkGates) {
        gate.resolve()
      }
      await Promise.all([...blockingBulk, ...previews, foreground, longWait])
    }
    expect(startedPreviews).toEqual(previewMethods)
  })

  it('queues external connector state polls in the long-wait lane without blocking foreground or bulk-read RPCs', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    const longWaitGates = Array.from({ length: 8 }, deferred)
    const blockingLongWait = longWaitGates.map((gate) =>
      pool.enqueue('env-1', 'git.push', () => gate.promise)
    )
    const startedPolls: string[] = []
    const connectorMethods = [
      'bots.slack.state',
      'bots.discord.state',
      'bots.linear.state',
      'bots.github.state'
    ]
    const polls = connectorMethods.map((method) =>
      pool.enqueue('env-1', method, async () => {
        startedPolls.push(method)
      })
    )
    let foregroundDone = false
    let bulkDone = false
    const foreground = pool.enqueue('env-1', 'bots.groups.read', async () => {
      foregroundDone = true
      return 'ok'
    })
    const bulk = pool.enqueue('env-1', 'files.readChunk', async () => {
      bulkDone = true
      return 'ok'
    })

    try {
      await flushMicrotasks()
      expect(startedPolls).toEqual([])
      expect(foregroundDone).toBe(true)
      expect(bulkDone).toBe(true)
    } finally {
      for (const gate of longWaitGates) {
        gate.resolve()
      }
      await Promise.all([...blockingLongWait, ...polls, foreground, bulk])
    }
    expect(startedPolls).toEqual(connectorMethods)
  })

  it('queues path-existence probes in the background lane so foreground chat reads remain unblocked', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    const bgGates = Array.from({ length: 8 }, deferred)
    const blockingBg = bgGates.map((gate) =>
      pool.enqueue('env-1', 'git.status', () => gate.promise)
    )
    const startedProbes: string[] = []
    const probeMethods = ['files.pathsExist', 'files.hostPathsExist']
    const probes = probeMethods.map((method) =>
      pool.enqueue('env-1', method, async () => {
        startedProbes.push(method)
      })
    )
    let foregroundDone = false
    const foreground = pool.enqueue('env-1', 'agentSession.history', async () => {
      foregroundDone = true
      return 'ok'
    })

    try {
      await flushMicrotasks()
      expect(startedProbes).toEqual([])
      expect(foregroundDone).toBe(true)
    } finally {
      for (const gate of bgGates) {
        gate.resolve()
      }
      await Promise.all([...blockingBg, ...probes, foreground])
    }
    expect(startedProbes).toEqual(probeMethods)

    // Verify path probes themselves never fill all foreground slots on an idle selector.
    const probeGates = Array.from({ length: 8 }, deferred)
    const saturatingProbes = probeGates.map((gate, index) =>
      pool.enqueue('env-1', probeMethods[index % probeMethods.length], () => gate.promise)
    )
    let fgWithProbesDone = false
    const fgWithProbes = pool.enqueue('env-1', 'agentSession.history', async () => {
      fgWithProbesDone = true
      return 'ok'
    })

    try {
      await flushMicrotasks()
      expect(fgWithProbesDone).toBe(true)
    } finally {
      for (const gate of probeGates) {
        gate.resolve()
      }
      await Promise.all([...saturatingProbes, fgWithProbes])
    }
  })
})
