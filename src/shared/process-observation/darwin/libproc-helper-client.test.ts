import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createLibprocHelperAddon } from './libproc-helper-client'

const originalEntry = process.env.ORCA_LIBPROC_HELPER_ENTRY
let tempDir: string | null = null

afterEach(() => {
  if (originalEntry === undefined) {
    delete process.env.ORCA_LIBPROC_HELPER_ENTRY
  } else {
    process.env.ORCA_LIBPROC_HELPER_ENTRY = originalEntry
  }
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

it(
  'exchanges libproc rows with its helper and abandons a stalled helper',
  async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-libproc-helper-'))
    const helper = join(tempDir, 'helper.cjs')
    writeFileSync(
      helper,
      `process.stdin.setEncoding('utf8')
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\\n')
    if (newline < 0) return
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    const request = JSON.parse(line)
    if (request.method === 'readProcessTable') {
      process.stdout.write(JSON.stringify({ id: request.id, ok: true, value: [{ pid: request.query.pids[0], ppid: 1, pgid: 1, tpgid: 0, tdev: -1, status: 2, flags: 0, sessionLeader: false, startSec: 1, comm: 'x' }] }) + '\\n')
    }
  }
})
`
    )
    process.env.ORCA_LIBPROC_HELPER_ENTRY = helper
    const addon = createLibprocHelperAddon()
    const rows = await addon.readProcessTable({ command: false, pids: [321] })
    expect(rows).toEqual([
      {
        pid: 321,
        ppid: 1,
        pgid: 1,
        tpgid: 0,
        tdev: -1,
        status: 2,
        flags: 0,
        sessionLeader: false,
        startSec: 1,
        comm: 'x'
      }
    ])

    await expect(addon.readProcessCwd?.(999)).rejects.toThrow('libproc helper read stalled')
    await expect(addon.readProcessTable({ command: false, pids: [1] })).rejects.toThrow(
      'cooling down'
    )
  },
  // The helper stall timeout is 1.5s; this leaves room for process startup and teardown.
  5_000
)
