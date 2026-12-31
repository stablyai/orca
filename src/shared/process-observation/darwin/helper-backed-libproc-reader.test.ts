import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHelperBackedReader } from './helper-backed-libproc-reader'
import type { LibprocAddon, LibprocProcessRow } from './libproc-addon'
import { resolveProcessQueryBinaryPath } from './process-query-binary-path'
import { createProcessQueryClient } from './process-query-client'

const ROW: LibprocProcessRow = {
  pid: 7,
  ppid: 1,
  pgid: 7,
  tpgid: 0,
  tdev: -1,
  status: 2,
  flags: 0,
  sessionLeader: false,
  startSec: 1,
  comm: 'x'
}
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

async function readerFor(script: string | null, recorded?: string) {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dir = await mkdtemp(join(tmpdir(), 'process-query-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const helper = join(dir, 'helper')
  if (script !== null) {
    await writeFile(helper, script.replaceAll('$DIR', dir), { mode: 0o755 })
  }
  if (recorded !== undefined) {
    await writeFile(`${helper}.sha256`, `${createHash('sha256').update(recorded).digest('hex')}\n`)
  }
  const client = createProcessQueryClient({
    // Longer than the test may take: a hung start must not be waited out.
    helloTimeoutMs: 60_000,
    resolveBinaryPath: () =>
      resolveProcessQueryBinaryPath({
        platform: 'darwin',
        execPath: join(dir, 'node'),
        argv1: '',
        env: { ORCA_DARWIN_PROCESS_QUERY_BIN: helper },
        moduleDir: dir
      })
  })
  cleanups.push(() => client.dispose())
  const builtIn: LibprocAddon = { readProcessTable: async () => [ROW] }
  return { dir, reader: createHelperBackedReader(client, () => builtIn) }
}

describe.skipIf(process.platform === 'win32')('a process reader that cannot work', () => {
  // One refused read starts a cool-down, and with it a Mac server's chats can fail to start.
  it.each([
    ['is missing', null],
    ['exits at once', '#!/bin/sh\nexit 1\n'],
    ['is killed', '#!/bin/sh\nkill -9 $$\n'],
    ['prints rubbish', '#!/bin/sh\necho rubbish rubbish rubbish\nsleep 30\n'],
    ['hangs', '#!/bin/sh\nexec sleep 30\n']
  ])('serves every read that arrives together when it %s', async (_name, script) => {
    const { reader } = await readerFor(script)
    const query = { command: false, pids: [7] }
    const reads = await Promise.all([1, 2, 3, 4].map(() => reader.readProcessTable(query)))
    expect(reads).toEqual([[ROW], [ROW], [ROW], [ROW]])
  })

  it('never runs a helper whose bytes changed', async () => {
    const { dir, reader } = await readerFor('#!/bin/sh\ntouch $DIR/ran\n', 'the packaged bytes')
    expect(await reader.readProcessTable({ command: false, pids: [7] })).toEqual([ROW])
    expect(existsSync(join(dir, 'ran'))).toBe(false)
  })
})
