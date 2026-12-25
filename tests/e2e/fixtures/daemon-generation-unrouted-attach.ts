import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../src/main/daemon/launch/daemon-spawner'
import { DaemonPtyAdapter } from '../../../src/main/daemon/providers/adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../../../src/main/daemon/providers/routing/daemon-pty-router'
import { attemptStablePaneAttach } from '../../../src/main/ipc/pty/pane/stable-pane-attach'

const legacyProtocol = 63
const currentProtocol = 64
const sessionId = 'unrouted-v63'
// Stable pane leaf IDs are UUIDs everywhere else; keep the fixture owner shaped like a real pane.
const leafId = '3f2b8c1e-6d4a-4f7b-9c2e-5a1d8e7f6b30'
const geometry = { cols: 100, rows: 30 }

async function waitForCanary<T>(
  source: Pick<DaemonPtyAdapter, 'onData'>,
  marker: string,
  send: () => Promise<T> | T
): Promise<T> {
  const observed = Promise.withResolvers<void>()
  let output = ''
  const unsubscribe = source.onData((event) => {
    if (event.id === sessionId) {
      output = (output + event.data).slice(-8_192)
      if (output.includes(marker)) {
        observed.resolve()
      }
    }
  })
  try {
    const result = await send()
    await observed.promise
    return result
  } finally {
    unsubscribe()
  }
}

async function main(): Promise<void> {
  const [daemonDir, cwd, canaryPath, nodeExecutable] = process.argv.slice(2)
  if (!daemonDir || !cwd || !canaryPath || !nodeExecutable) {
    throw new Error('Missing isolated daemon generation fixture arguments')
  }
  const connect = (protocolVersion: number) =>
    new DaemonPtyAdapter({
      protocolVersion,
      socketPath: getDaemonSocketPath(daemonDir, protocolVersion),
      tokenPath: getDaemonTokenPath(daemonDir, protocolVersion)
    })
  const seed = connect(legacyProtocol)
  const nonce = randomUUID()
  let router: DaemonPtyRouter | undefined
  try {
    const original = await waitForCanary(seed, `ORCA_GENERATION_CANARY_READY saved ${nonce}`, () =>
      seed.spawn({
        ...geometry,
        sessionId,
        isNewSession: true,
        cwd,
        shellOverride: '/bin/sh',
        terminalShellArgs: [
          '-c',
          'exec "$@"',
          'orca-fixture',
          nodeExecutable,
          canaryPath,
          'saved',
          nonce
        ]
      })
    )
    assert.ok(original.incarnationId)
    assert.ok(original.pid)
    await seed.disconnectOnly()

    const current = connect(currentProtocol)
    const legacy = connect(legacyProtocol)
    const reconnect = new DaemonPtyRouter({ current, legacy: [legacy] })
    router = reconnect
    let legacyAttachAttempts = 0
    const spawnLegacy = legacy.spawn.bind(legacy)
    legacy.spawn = async (options) => {
      legacyAttachAttempts++
      return spawnLegacy(options)
    }
    const list = current.listProcesses.bind(current)
    const listingReady = Promise.withResolvers<void>()
    const publishRoute = Promise.withResolvers<void>()
    let held = false
    current.listProcesses = async (options) => {
      const first = !held
      held = true
      const rows = await list(options)
      if (first) {
        listingReady.resolve()
        await publishRoute.promise
      }
      return rows
    }

    const pending = attemptStablePaneAttach({
      runtime: undefined,
      owner: {
        tabId: 'tab',
        leafId,
        ptyId: original.id,
        hasPersistedBinding: true,
        incarnationId: original.incarnationId,
        persistedIncarnationId: original.incarnationId
      },
      provider: reconnect,
      spawnOptions: geometry
    })
    try {
      assert.equal(
        await Promise.race([
          listingReady.promise.then(() => 'listed'),
          pending.then(() => 'early')
        ]),
        'listed'
      )
      const unrelated = await reconnect.spawn({
        ...geometry,
        sessionId: 'unrelated-v64',
        isNewSession: true,
        cwd,
        shellOverride: '/bin/sh',
        terminalShellArgs: []
      })
      assert.equal(unrelated.id, 'unrelated-v64')
      assert.ok(unrelated.incarnationId)
      assert.equal(unrelated.exitedBeforeSpawnReply, undefined)
    } finally {
      publishRoute.resolve()
    }
    const attached = await pending.catch((error: unknown) => {
      if (error instanceof Error && error.message === 'terminal_pane_owner_unverified') {
        assert.equal(legacyAttachAttempts, 0)
        throw new Error('Stable adoption refused before the v63 attach', { cause: error })
      }
      throw error
    })
    assert.ok('attached' in attached)
    const { result } = attached.attached
    assert.equal(legacyAttachAttempts, 1)
    assert.equal(result.id, original.id)
    assert.equal(result.incarnationId, original.incarnationId)
    assert.equal(result.pid, original.pid)

    const reconnectNonce = randomUUID()
    await waitForCanary(reconnect, `ORCA_GENERATION_CANARY_ACK saved ${reconnectNonce}`, () => {
      reconnect.write(sessionId, `PING saved ${reconnectNonce}\r`)
    })
  } finally {
    // Report teardown failures without replacing the attach outcome.
    const teardown = await Promise.allSettled([router?.disconnectOnly(), seed.disconnectOnly()])
    router?.dispose()
    seed.dispose()
    for (const result of teardown) {
      if (result.status === 'rejected') {
        console.error('Fixture teardown failed', result.reason)
      }
    }
  }
}

type FixtureResult = { type: 'unrouted-attach-proven' } | { type: 'error'; message: string }

// The refused lookup and daemon sockets can keep the loop alive after teardown.
// Exit explicitly once the parent has the result and stderr is flushed.
function exitWith(code: 0 | 1, result: FixtureResult): void {
  const exit = (status: number) => process.exit(status)
  // An unconfirmed report must not pass, so a stalled flush exits as a failure.
  const fallback = setTimeout(() => exit(1), 2_000)
  const flushThenExit = (status: number) => {
    process.stderr.write('', () => {
      clearTimeout(fallback)
      exit(status)
    })
  }
  if (!process.send) {
    console.error('Fixture has no IPC channel to report its result')
    flushThenExit(1)
    return
  }
  process.send(result, (error: Error | null) => {
    if (error) {
      console.error('Fixture could not report its result', error)
    }
    flushThenExit(error ? 1 : code)
  })
}

void main().then(
  () => exitWith(0, { type: 'unrouted-attach-proven' }),
  (error: unknown) => {
    console.error(error)
    exitWith(1, {
      type: 'error',
      message: error instanceof Error ? (error.stack ?? error.message) : String(error)
    })
  }
)
