/** Real native close after a saved launch is cancelled; retain unknown outcomes. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs, { mkdtemp, realpath, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RexPtyProvider } from '../../../src/main/providers/rex-pty/rex-pty-provider'
import { RexSessionStore } from '../../../src/main/providers/rex-pty/rex-session-store'
import type { RexSessionRecord } from '../../../src/main/providers/rex-pty/rex-session-record'
import { RexWire } from '../../../src/main/providers/rex-pty/rex-wire'
import { createRexSnapshotDecoder } from '../../../src/main/providers/rex-pty/rex-snapshot-worker'
import { createRexLaunchPayloadFactory } from '../../../src/main/providers/rex-pty/rex-launch-worker'

const [socket, wasm, worker, launcher, mode] = process.argv.slice(2)
assert(socket?.includes('/rx-core.') && wasm && worker && launcher)
assert(mode === 'confirmed' || mode === 'uncertain' || mode === 'gate-cleanup')

async function main() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rex-cancel-save-')))
  const records = join(dir, 'records')
  const signal = new AbortController()
  class CancellingStore extends RexSessionStore {
    override async save(record: RexSessionRecord) {
      await super.save(record)
      signal.abort()
    }
  }
  const store = new CancellingStore(records)
  const make = (storage: RexSessionStore) =>
    new RexPtyProvider(
      socket,
      storage,
      createRexSnapshotDecoder(wasm, worker),
      createRexLaunchPayloadFactory(launcher, dir)
    )
  const provider = make(store)
  const id = `rex-${randomUUID()}`
  const opts = {
    sessionId: id,
    isNewSession: true,
    cols: 80,
    rows: 24,
    cwd: dir,
    shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-i']
  }
  const original = RexWire.prototype.send
  const originalRm = fs.rm
  let failedGate: string | undefined
  try {
    if (mode === 'gate-cleanup') {
      fs.rm = async (path, options) => {
        if (String(path).startsWith(join(tmpdir(), 'orca-rex-gate-'))) {
          failedGate = String(path)
          throw new Error('injected FIFO directory cleanup failure')
        }
        return originalRm(path, options)
      }
      syncBuiltinESMExports()
    }
    if (mode === 'uncertain') {
      RexWire.prototype.send = function (data) {
        if (typeof data === 'string' && JSON.parse(data).method === 'block.close') {
          throw new Error('injected unknown close outcome')
        }
        return original.call(this, data)
      }
    }
    try {
      await assert.rejects(
        provider.spawn({ ...opts, signal: signal.signal }),
        mode !== 'uncertain'
          ? /Rex launch lost before gate release/
          : /Rex release and cleanup failed/
      )
    } finally {
      RexWire.prototype.send = original
      fs.rm = originalRm
      syncBuiltinESMExports()
    }
    assert(signal.signal.aborted)
    const reopened = new RexSessionStore(records)
    const next = make(reopened)
    if (mode !== 'uncertain') {
      if (mode === 'gate-cleanup') {
        assert(failedGate, 'gate cleanup failure was not injected')
      }
      assert.equal(provider.hasPty(id), false)
      assert.deepEqual(await reopened.pendingFreshIds(), [])
      assert.deepEqual(await reopened.list(), [])
      assert.deepEqual(await next.listProcesses(), [])
      const retry = await next.spawn(opts)
      assert.equal(retry.id, id)
      await next.shutdown(id, { expectedIncarnationId: retry.incarnationId })
      assert.deepEqual(await reopened.list(), [])
      console.log(
        'PASS saved launch cancelled, confirmed close clears inventory and permits exact fresh retry'
      )
    } else {
      assert.deepEqual(await reopened.pendingFreshIds(), [id])
      await assert.rejects(next.listProcesses(), /launch outcome unknown/)
      await assert.rejects(next.spawn(opts), /launch outcome unknown/)
      console.log('PASS uncertain close retains fence and prevents redispatch')
    }
  } finally {
    RexWire.prototype.send = original
    fs.rm = originalRm
    syncBuiltinESMExports()
    if (failedGate) {
      await originalRm(failedGate, { recursive: true, force: true })
    }
    await rm(dir, { recursive: true, force: true })
  }
}
void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
