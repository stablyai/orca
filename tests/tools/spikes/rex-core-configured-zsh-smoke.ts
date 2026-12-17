/** Verify explicit zsh argv and pane-specific history on a disposable native server. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RexPtyProvider } from '../../../src/main/providers/rex-pty/rex-pty-provider'
import { RexSessionStore } from '../../../src/main/providers/rex-pty/rex-session-store'
import { createRexSnapshotDecoder } from '../../../src/main/providers/rex-pty/rex-snapshot-worker'
import { createRexLaunchPayloadFactory } from '../../../src/main/providers/rex-pty/rex-launch-worker'

const [socket, wasm, worker, launcher] = process.argv.slice(2)
assert(socket?.includes('/rx-core.') && wasm && worker && launcher)
async function main() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rex-configured-zsh-')))
  const pane = join(dir, 'pane')
  const home = join(dir, 'home')
  const ambient = join(dir, 'ambient')
  const history = join(dir, 'history')
  const store = new RexSessionStore(join(dir, 'records'))
  const provider = new RexPtyProvider(
    socket,
    store,
    createRexSnapshotDecoder(wasm, worker),
    createRexLaunchPayloadFactory(launcher, dir)
  )
  const previous = process.env.ZDOTDIR
  try {
    await Promise.all([mkdir(pane), mkdir(home), mkdir(ambient)])
    await writeFile(join(pane, '.zshrc'), "printf 'ZDOTDIR_%s\\n' PANE\n")
    await writeFile(join(ambient, '.zshrc'), "printf 'ZDOTDIR_%s\\n' WRONG\n")
    process.env.ZDOTDIR = ambient
    for (const terminalShellArgs of [[], ['-i'], ['-il']]) {
      const id = `rex-${randomUUID()}`
      let output = ''
      const off = provider.onData((e) => {
        if (e.id === id) {
          output += e.data
        }
      })
      try {
        const result = await provider.spawn({
          sessionId: id,
          isNewSession: true,
          cols: 80,
          rows: 24,
          cwd: dir,
          shellOverride: '/bin/zsh',
          terminalShellArgs,
          env: { HOME: home, ZDOTDIR: pane, ORCA_HISTFILE: history }
        })
        const until = async (marker: string) => {
          const deadline = Date.now() + 5000
          while (!output.includes(marker)) {
            assert(Date.now() < deadline, `Missing ${marker}`)
            await delay(20)
          }
        }
        await until('ZDOTDIR_PANE')
        assert(!output.includes('ZDOTDIR_WRONG'))
        assert.equal(
          (await provider.writeWithSettlement(id, 'printf "HISTORY_%s\\n" "$HISTFILE"\r')).outcome,
          'accepted'
        )
        await until(`HISTORY_${history}`)
        await provider.shutdown(id, { expectedIncarnationId: result.incarnationId })
        console.log('PASS zsh', JSON.stringify(terminalShellArgs), 'pane rc and scoped history')
      } finally {
        off()
        if (provider.hasPty(id)) {
          await provider.shutdown(id, {}).catch(() => undefined)
        }
      }
    }
  } finally {
    if (previous === undefined) {
      delete process.env.ZDOTDIR
    } else {
      process.env.ZDOTDIR = previous
    }
    await rm(dir, { recursive: true, force: true })
  }
}
void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
