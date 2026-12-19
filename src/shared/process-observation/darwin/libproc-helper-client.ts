import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { basename, dirname, join } from 'node:path'
import { nodeModeEnv } from '../../runtime/install-sibling-require'
import type { LibprocAddon, LibprocProcessRow, LibprocQuery } from './libproc-native-loader'
import type { LibprocHelperRequest, LibprocHelperResponse } from './libproc-helper-protocol'

const HELPER_ENTRY_FILE = 'libproc-helper-entry.js'
const HELPER_REQUEST_TIMEOUT_MS = 1_500
const HELPER_RESTART_COOLDOWN_MS = 30_000

type PendingCall = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

let helper: ChildProcessWithoutNullStreams | null = null
let unhealthyUntil = 0
let nextId = 1
const pending = new Map<number, PendingCall>()

function bundleDir(): string {
  return basename(__dirname) === 'chunks' ? dirname(__dirname) : __dirname
}

function helperEntryPath(): string {
  const override = process.env.ORCA_LIBPROC_HELPER_ENTRY?.trim()
  if (override) {
    return override
  }
  const argvEntry = process.argv[1]
  if (argvEntry && basename(argvEntry) === 'daemon-entry.js') {
    return join(dirname(argvEntry), HELPER_ENTRY_FILE)
  }
  const dir = bundleDir()
  if (typeof process.resourcesPath === 'string' && dir.includes('app.asar')) {
    return join(process.resourcesPath, 'app.asar.unpacked', 'out', 'main', HELPER_ENTRY_FILE)
  }
  return join(dir, HELPER_ENTRY_FILE)
}

function failHelper(child: ChildProcessWithoutNullStreams, error: Error): void {
  if (helper === child) {
    helper = null
    unhealthyUntil = Date.now() + HELPER_RESTART_COOLDOWN_MS
  }
  child.removeAllListeners()
  child.stderr.removeAllListeners()
  child.stdout.removeAllListeners()
  child.stdin.removeAllListeners()
  try {
    child.stdin.destroy()
  } catch {
    /* already closed */
  }
  try {
    child.kill('SIGKILL')
  } catch {
    /* already gone */
  }
  child.unref()
  for (const call of pending.values()) {
    clearTimeout(call.timer)
    call.reject(error)
  }
  pending.clear()
}

function spawnHelper(): ChildProcessWithoutNullStreams {
  if (Date.now() < unhealthyUntil) {
    throw new Error('libproc helper is cooling down after a stalled read')
  }
  const env = nodeModeEnv(process.env)
  delete env.NODE_CHANNEL_FD
  delete env.NODE_CHANNEL_SERIALIZATION_MODE
  delete env.NODE_UNIQUE_ID
  delete env.ORCA_LIBPROC_HELPER_ENTRY
  const child = spawnProcess({
    program: process.execPath,
    args: [helperEntryPath()],
    stdio: ['pipe', 'pipe', 'pipe'],
    env
  })
  let buffer = ''
  const fail = (error: Error): void => failHelper(child, error)
  child.stderr.resume()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline === -1) {
        return
      }
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (!line.trim()) {
        continue
      }
      let response: LibprocHelperResponse
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON frame from our own helper process, shape enforced by protocol
        response = JSON.parse(line) as LibprocHelperResponse
      } catch {
        continue
      }
      const call = pending.get(response.id)
      if (!call) {
        continue
      }
      clearTimeout(call.timer)
      pending.delete(response.id)
      if (response.ok) {
        call.resolve(response.value)
      } else {
        call.reject(new Error(response.error.message))
      }
    }
  })
  child.stdout.on('error', () => fail(new Error('libproc helper stdout error')))
  child.stdin.on('error', () => fail(new Error('libproc helper stdin error')))
  child.on('error', (error) => fail(error))
  child.on('exit', (code, signal) =>
    fail(new Error(`libproc helper exited (${code ?? signal ?? 'unknown'})`))
  )
  helper = child
  return child
}

function request<T>(build: (id: number) => LibprocHelperRequest): Promise<T> {
  try {
    const child = helper ?? spawnHelper()
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (helper === child) {
          failHelper(child, new Error('libproc helper read stalled'))
        }
      }, HELPER_REQUEST_TIMEOUT_MS)
      timer.unref?.()
      pending.set(id, {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: response protocol value matches the requested method's T
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })
      try {
        child.stdin.write(`${JSON.stringify(build(id))}\n`)
      } catch (error) {
        clearTimeout(timer)
        pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}

/** Native process lookups proxied to an isolated helper process so a wedged syscall cannot pin the host's libuv pool. */
export function createLibprocHelperAddon(): LibprocAddon {
  return {
    readProcessTable: (query: LibprocQuery) =>
      request<LibprocProcessRow[] | null>((id) => ({
        id,
        method: 'readProcessTable',
        query
      })),
    readProcessCwd: (pid: number) =>
      request<string | null>((id) => ({ id, method: 'readProcessCwd', pid })),
    readProcessPath: (pid: number) =>
      request<string | null>((id) => ({ id, method: 'readProcessPath', pid }))
  }
}
