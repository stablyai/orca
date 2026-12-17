/** Disposable native Rex server only; inject failures at the controller boundary. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { RexControl } from '../../../src/main/providers/rex-pty/rex-control'
import { RexPtyProvider } from '../../../src/main/providers/rex-pty/rex-pty-provider'
import { RexSessionStore } from '../../../src/main/providers/rex-pty/rex-session-store'
import { RexPrivateJournal } from '../../../src/main/providers/rex-pty/rex-private-journal'
import { RexCreateNotSent } from '../../../src/main/providers/rex-pty/rex-rpc-rejection'
import {
  rexPendingRpcBudget,
  rexSendBudget
} from '../../../src/main/providers/rex-pty/rex-memory-budget'
import { createRexSnapshotDecoder } from '../../../src/main/providers/rex-pty/rex-snapshot-worker'
import { createRexLaunchPayloadFactory } from '../../../src/main/providers/rex-pty/rex-launch-worker'

const [socket, wasm, worker, launcher, mode] = process.argv.slice(2)
assert(socket && wasm && worker && launcher && socket.includes('/rx-core.'))
assert(['rpc-budget', 'send-budget', 'cancel', 'post-create'].includes(mode))
async function inventory() {
  const ctl = await RexControl.connect(socket)
  try {
    return (
      (
        await ctl.call(
          'session.list',
          {},
          z.object({ sessions: z.array(z.unknown()).nullable() }).parse
        )
      ).sessions ?? []
    )
  } finally {
    ctl.close()
  }
}
async function main() {
  assert.equal((await inventory()).length, 0)
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rex-not-sent-')))
  const records = join(dir, 'records')
  const store = new RexSessionStore(records)
  const provider = new RexPtyProvider(
    socket,
    store,
    createRexSnapshotDecoder(wasm, worker),
    createRexLaunchPayloadFactory(launcher, dir)
  )
  const id = `rex-${randomUUID()}`
  const signal = new AbortController()
  const opts = {
    sessionId: id,
    isNewSession: true,
    cols: 80,
    rows: 24,
    cwd: dir,
    shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-i']
  }
  const original = RexPrivateJournal.prototype.publish
  let release: (() => void) | undefined
  let injected = 0
  try {
    RexPrivateJournal.prototype.publish = async function (name, data) {
      const result = await original.call(this, name, data)
      if (result && name.startsWith('dispatch-') && mode !== 'post-create') {
        injected++
        if (mode === 'cancel') {
          signal.abort()
        } else {
          const budget = mode === 'rpc-budget' ? rexPendingRpcBudget : rexSendBudget
          release = budget.reserve(16 * 1024 * 1024 - budget.usage().bytes)
          assert(release)
        }
      }
      return result
    }
    try {
      if (mode === 'post-create') {
        await assert.rejects(
          provider.spawn({
            ...opts,
            onPtySpawnCommitted: () => {
              injected++
              release = rexPendingRpcBudget.reserve(
                16 * 1024 * 1024 - rexPendingRpcBudget.usage().bytes
              )
              assert(release)
            }
          })
        )
      }
      if (mode !== 'post-create') {
        await assert.rejects(provider.spawn({ ...opts, signal: signal.signal }), RexCreateNotSent)
      }
    } finally {
      RexPrivateJournal.prototype.publish = original
      release?.()
    }
    assert.equal(injected, 1)
    if (mode === 'post-create') {
      assert.deepEqual(await store.pendingFreshIds(), [id])
      assert.equal((await inventory()).length, 1)
      await assert.rejects(provider.spawn(opts), /launch outcome unknown/)
      assert.equal((await inventory()).length, 1)
      console.log('PASS post-create refusal retains fence; successful native create not replayed')
    } else {
      assert.deepEqual(await store.pendingFreshIds(), [])
      assert.deepEqual(await readdir(join(records, 'fresh-evidence')), [])
      assert.equal((await inventory()).length, 0)
      console.log('PASS', mode, 'proven not sent, no native sessions and no intent/evidence')
      const retry = await provider.spawn(opts)
      assert.equal(retry.id, id)
      assert.equal((await inventory()).length, 1)
      await provider.shutdown(id, { expectedIncarnationId: retry.incarnationId })
      assert.deepEqual(await store.pendingFreshIds(), [])
      console.log('PASS identical identity retried once, exact close and reservation cleanup')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
