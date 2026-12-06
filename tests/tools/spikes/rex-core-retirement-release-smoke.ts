/** Disposable native Rex server only; inject failures at the controller boundary. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RexPtyProvider } from '../../../src/main/providers/rex-pty/rex-pty-provider'
import { RexSessionStore } from '../../../src/main/providers/rex-pty/rex-session-store'
import { RexWire } from '../../../src/main/providers/rex-pty/rex-wire'
import { RexPrivateJournal } from '../../../src/main/providers/rex-pty/rex-private-journal'
import { createRexSnapshotDecoder } from '../../../src/main/providers/rex-pty/rex-snapshot-worker'
import { createRexLaunchPayloadFactory } from '../../../src/main/providers/rex-pty/rex-launch-worker'
const [socket, wasm, worker, launcher] = process.argv.slice(2)
assert(socket?.includes('/rx-core.') && wasm && worker && launcher)
async function main() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rex-retire-release-')))
  const records = join(dir, 'records')
  const store = new RexSessionStore(records)
  const provider = new RexPtyProvider(
    socket,
    store,
    createRexSnapshotDecoder(wasm, worker),
    createRexLaunchPayloadFactory(launcher, dir)
  )
  const opts = (id: string) => ({
    sessionId: id,
    isNewSession: true,
    cols: 80,
    rows: 24,
    cwd: dir,
    shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-i']
  })
  const send = RexWire.prototype.send
  const next = RexWire.prototype.next
  let closeId: string | undefined,
    sent = 0,
    receipts = 0,
    mode = 'post-close'
  const ids = [0, 1].map(() => `rex-${randomUUID()}`)
  try {
    for (const id of ids) {
      const initial = await provider.spawn(opts(id))
      const record = await store.read(id)
      assert(initial.incarnationId)
      closeId = undefined
      RexWire.prototype.send = function (data) {
        if (typeof data === 'string') {
          const parsed = JSON.parse(data)
          if (parsed.method === 'block.close') {
            sent++
            assert(sent <= 2, 'unexpected duplicate close')
            closeId = parsed.id
            if (mode === 'pre-close') {
              throw new Error('fixture refused close before send')
            }
          }
        }
        return send.call(this, data)
      }
      RexWire.prototype.next = async function (timeout) {
        const frame = await next.call(this, timeout)
        let parsed
        try {
          parsed = JSON.parse(frame.toString())
        } catch {
          return frame
        }
        if (
          mode === 'post-close' &&
          closeId &&
          parsed.type === 'response' &&
          parsed.id === closeId &&
          parsed.payload?.block_id === record.blockId
        ) {
          receipts++
          throw new Error('fixture read failure after successful native close')
        }
        return frame
      }
      await assert.rejects(provider.shutdown(id, { expectedIncarnationId: initial.incarnationId }))
      const pending = await store.retirements.read(record)
      assert(pending?.attempt && pending.ownerPid === process.pid)
      const released = new RexPrivateJournal(join(records, 'retirement-released'))
      assert((await released.listNames()).includes(`released-${pending.attempt}.json`))
      const other = new RexPtyProvider(
        socket,
        new RexSessionStore(records),
        createRexSnapshotDecoder(wasm, worker)
      )
      if (mode === 'post-close') {
        assert.equal(receipts, 1)
        assert.deepEqual(await other.listProcesses({ ptyIds: [id] }), [])
        assert.deepEqual(await store.list({ ptyIds: [id] }), [])
        assert.equal(await store.retirements.read(record), null)
        assert.equal(sent, 1)
        assert.deepEqual(await released.listNames(), [])
        console.log(
          'PASS native successful close response lost; same living controller reconciles without second close'
        )
      } else {
        await assert.rejects(other.listProcesses({ ptyIds: [id] }), /termination outcome unknown/)
        await assert.rejects(other.shutdown(id, {}), /no second close/)
        assert.equal(sent, 2)
        assert(await store.retirements.read(record))
        assert.equal((await store.list({ ptyIds: [id] })).length, 1)
        console.log('PASS released but still-live block remains fenced; no close replay')
      }
      mode = 'pre-close'
    }
  } finally {
    RexWire.prototype.send = send
    RexWire.prototype.next = next
    // This disposable server is terminated by the outer runner; no forced process cleanup.
    await rm(dir, { recursive: true, force: true })
  }
}
void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
