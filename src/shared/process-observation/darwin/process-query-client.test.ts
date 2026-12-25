import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProcessQueryClient } from './process-query-client'
import {
  OP_PING,
  OP_READ_CWD,
  OP_READ_PATH,
  OP_READ_TABLE,
  PROTO_VERSION,
  STATUS_OK,
  createFrameReader,
  decodePathBody,
  decodePingBody,
  decodeResponseFrame,
  decodeTableBody,
  encodePingRequest,
  encodeReadPathRequest,
  encodeReadTableRequest,
  isProcessQueryStalledError
} from './process-query-protocol'

const REPO_ROOT = resolve(__dirname, '../../../..')
const HOST_HELPER = join(
  REPO_ROOT,
  'native',
  'process-query-macos',
  '.build',
  `darwin-${process.arch}`,
  'orca-process-query'
)

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('process-query binary protocol codec', () => {
  it('encodes requests with v1 framing and rejects exclusive/invalid selectors', () => {
    const ping = encodePingRequest(42)
    expect(ping.readUInt32BE(0)).toBe(6)
    expect(ping[4]).toBe(PROTO_VERSION)
    expect(ping[5]).toBe(OP_PING)
    expect(ping.readUInt32BE(6)).toBe(42)

    const cwdReq = encodeReadPathRequest(7, OP_READ_CWD, 1234)
    expect(cwdReq[5]).toBe(OP_READ_CWD)
    expect(cwdReq.readInt32BE(10)).toBe(1234)

    const pathReq = encodeReadPathRequest(8, OP_READ_PATH, 5678)
    expect(pathReq[5]).toBe(OP_READ_PATH)
    expect(pathReq.readInt32BE(10)).toBe(5678)

    const tableReq = encodeReadTableRequest(9, { command: true, pids: [10, 10, 20], ctype: 'C' })
    expect(tableReq[5]).toBe(OP_READ_TABLE)
    // Deduplicates pids: 2 unique pids (10, 20)
    expect(tableReq.readUInt32BE(14)).toBe(2)

    expect(() => encodeReadTableRequest(10, { command: false, pids: [1], tty: 's001' })).toThrow(
      /exclusive/
    )
    expect(() => encodeReadTableRequest(11, { command: false, pids: [0] })).toThrow(
      /positive integers/
    )
    expect(() => encodeReadPathRequest(12, OP_READ_CWD, -1)).toThrow(/invalid pid/)
    const tooManyPids = Array.from({ length: 16_384 }, (_, idx) => idx + 1)
    expect(() => encodeReadTableRequest(13, { command: false, pids: tooManyPids })).toThrow(
      /exceeds/
    )
  })

  it('parses chunked frames and rejects malformed payloads', () => {
    const body = Buffer.alloc(4)
    body.writeUInt32BE(648, 0)
    const frame = Buffer.alloc(14)
    frame.writeUInt32BE(10, 0)
    frame[4] = PROTO_VERSION
    frame[5] = STATUS_OK
    frame.writeUInt32BE(99, 6)
    body.copy(frame, 10)

    const reader = createFrameReader()
    expect(reader.push(frame.subarray(0, 3))).toEqual([])
    expect(reader.push(frame.subarray(3, 8))).toEqual([])
    const decoded = reader.push(frame.subarray(8))
    expect(decoded).toHaveLength(1)
    expect(decoded[0].reqId).toBe(99)
    expect(decodePingBody(decoded[0].body)).toBe(648)

    expect(() => decodeResponseFrame(Buffer.from([2, 0, 0, 0, 0, 1]))).toThrow(/protocol version/)
    expect(() => decodePathBody(Buffer.from([0, 0, 0, 99, 65]))).toThrow(/Malformed/)
    expect(() => decodeTableBody(Buffer.from([0, 0, 0, 1, 0]))).toThrow(/Truncated/)
  })
})

describe.skipIf(process.platform !== 'darwin' || !existsSync(HOST_HELPER))(
  'orca-process-query real macOS helper integration',
  () => {
    it('reads current process table, cwd, executable path, and rejects non-/dev tty paths', async () => {
      const client = createProcessQueryClient({
        resolveBinaryPath: async () => HOST_HELPER
      })
      try {
        const pidRows = await client.readProcessTable({
          command: true,
          pids: [process.pid],
          ctype: 'C'
        })
        expect(pidRows).not.toBeNull()
        const self = pidRows?.find((row) => row.pid === process.pid)
        expect(self).toBeDefined()
        expect(self?.ppid).toBe(process.ppid)
        expect(self?.startSec).toBeGreaterThan(0)
        expect(self?.startUsec).toBeGreaterThanOrEqual(0)
        expect(self?.comm.length).toBeGreaterThan(0)
        expect(self?.command?.length).toBeGreaterThan(0)
        expect(self?.commandIncomplete).toBe(false)

        const allRows = await client.readProcessTable({ command: false })
        expect(allRows?.some((row) => row.pid === process.pid)).toBe(true)

        // Nonexistent and traversal / non-/dev tty selectors must return null without touching host FS.
        expect(
          await client.readProcessTable({ command: false, tty: 'nonexistent_orca_tty' })
        ).toBeNull()
        expect(await client.readProcessTable({ command: false, tty: '/etc/passwd' })).toBeNull()
        expect(await client.readProcessTable({ command: false, tty: '../etc/passwd' })).toBeNull()

        const cwd = await client.readProcessCwd(process.pid)
        expect(cwd ? realpathSync(cwd) : null).toBe(realpathSync(process.cwd()))

        const exe = await client.readProcessPath(process.pid)
        expect(exe).not.toBeNull()
        expect(exe ? existsSync(exe) : false).toBe(true)
        if (!('Bun' in globalThis)) {
          expect(exe ? realpathSync(exe) : null).toBe(realpathSync(process.execPath))
        }

        // Empty argv[0] must fail closed (commandIncomplete) and never leak env vars into command.
        // Node/Bun spawn treats empty argv0 as unset, so use python3's Popen(["", "2"], executable="/bin/sleep").
        const { spawn } = await import('node:child_process')
        const launcher = spawn(
          '/usr/bin/python3',
          [
            '-c',
            'import subprocess, time; p = subprocess.Popen(["", "5"], executable="/bin/sleep", env={"ORCA_SENTINEL_ENV": "LEAK_TEST_123"}); print(p.pid, flush=True); time.sleep(5)'
          ],
          { stdio: ['ignore', 'pipe', 'ignore'] }
        )
        let targetPid: number | null = null
        try {
          targetPid = await new Promise<number | null>((resolvePid) => {
            let out = ''
            launcher.stdout?.on('data', (chunk: Buffer) => {
              out += chunk.toString('utf8')
              const line = out.split('\n')[0]?.trim()
              if (line && /^\d+$/.test(line)) {
                resolvePid(Number(line))
              }
            })
            launcher.once('exit', () => resolvePid(null))
          })
          if (targetPid !== null) {
            const rows = await client.readProcessTable({
              command: true,
              pids: [targetPid],
              ctype: 'C'
            })
            const row = rows?.find((entry) => entry.pid === targetPid)
            expect(row).toBeDefined()
            expect(row?.command).not.toContain('ORCA_SENTINEL_ENV')
            expect(row?.command).not.toContain('LEAK_TEST_123')
            expect(row?.commandIncomplete).toBe(true)
          }
        } finally {
          if (targetPid !== null) {
            try {
              process.kill(targetPid, 'SIGKILL')
            } catch {
              /* already exited */
            }
          }
          launcher.kill('SIGKILL')
        }
      } finally {
        client.dispose()
      }
    })

    it('abandons stalled helper, quarantines scans while keeping pids alive, and enforces orphan cap', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-pq-stall-'))
      tempDirs.push(dir)
      const stubPath = join(dir, 'stub-helper')
      // Stub answers OP_PING (4) and OP_READ_TABLE with select_pids (flag 0x02),
      // but hangs forever on whole-table scans to simulate a wedged KERN_PROC_ALL.
      const script = [
        `#!${process.execPath}`,
        'let buf = Buffer.alloc(0);',
        'process.stdin.on("data", (chunk) => {',
        '  buf = Buffer.concat([buf, chunk]);',
        '  while (buf.length >= 4) {',
        '    const len = buf.readUInt32BE(0);',
        '    if (buf.length < 4 + len) return;',
        '    const payload = buf.subarray(4, 4 + len);',
        '    buf = buf.subarray(4 + len);',
        '    const op = payload[1];',
        '    const reqId = payload.readUInt32BE(2);',
        '    if (op === 4) {',
        '      const resp = Buffer.alloc(14);',
        '      resp.writeUInt32BE(10, 0); resp[4] = 1; resp[5] = 0; resp.writeUInt32BE(reqId, 6); resp.writeUInt32BE(648, 10);',
        '      process.stdout.write(resp);',
        '    } else if (op === 1 && (payload[6] & 0x02) !== 0) {',
        '      const resp = Buffer.alloc(14);',
        '      resp.writeUInt32BE(10, 0); resp[4] = 1; resp[5] = 0; resp.writeUInt32BE(reqId, 6); resp.writeUInt32BE(0, 10);',
        '      process.stdout.write(resp);',
        '    }',
        '    // Whole-table scan (op === 1, no select_pids) intentionally never replies.',
        '  }',
        '});'
      ].join('\n')
      writeFileSync(stubPath, script, 'utf8')
      chmodSync(stubPath, 0o755)

      const client = createProcessQueryClient({
        resolveBinaryPath: async () => stubPath,
        tableWatchdogMs: 120,
        helloTimeoutMs: 2_000,
        maxAbandonedTable: 2
      })
      try {
        // 1. Two concurrent whole-table scans: first stalls, second is quarantined before dispatch
        // (must NOT consume the second slot reserved for per-PID reads).
        const scan1 = client.readProcessTable({ command: false })
        const scan2 = client.readProcessTable({ command: false, tty: 's001' })
        await expect(scan1).rejects.toSatisfy(isProcessQueryStalledError)
        await expect(scan2).rejects.toSatisfy(isProcessQueryStalledError)
        // 2. Subsequent scan is immediately quarantined without abandoning another worker.
        await expect(client.readProcessTable({ command: false })).rejects.toSatisfy(
          isProcessQueryStalledError
        )
        expect(client.abandonedCounts().table).toBeLessThanOrEqual(1)
        // 3. Per-PID query still succeeds on a fresh worker despite scan quarantine!
        const pidResult = await client.readProcessTable({ command: false, pids: [process.pid] })
        expect(pidResult).toEqual([])
      } finally {
        client.dispose()
      }
    })
  }
)
