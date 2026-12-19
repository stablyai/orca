// Isolated helper process: libproc/sysctl lookups can wedge in the kernel on a hung mount, so they never share the host's libuv pool.
import { loadNativeLibprocAddon } from './libproc-native-loader'
import type {
  LibprocHelperRequest,
  LibprocHelperResponse,
  LibprocHelperValue
} from './libproc-helper-protocol'

const addon = loadNativeLibprocAddon()
let buffer = ''
let inflight = 0
let stdinEnded = false

function send(response: LibprocHelperResponse): void {
  try {
    process.stdout.write(`${JSON.stringify(response)}\n`)
  } catch {
    process.exit(0)
  }
}

function exitIfDrained(): void {
  if (stdinEnded && inflight === 0) {
    process.exit(0)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function handle(request: LibprocHelperRequest): Promise<void> {
  try {
    if (!addon) {
      throw new Error('libproc addon unavailable')
    }
    let value: LibprocHelperValue
    switch (request.method) {
      case 'readProcessTable':
        value = await addon.readProcessTable(request.query)
        break
      case 'readProcessCwd':
        if (!addon.readProcessCwd) {
          throw new Error('libproc cwd reader unavailable')
        }
        value = await addon.readProcessCwd(request.pid)
        break
      case 'readProcessPath':
        if (!addon.readProcessPath) {
          throw new Error('libproc path reader unavailable')
        }
        value = await addon.readProcessPath(request.pid)
        break
    }
    send({ id: request.id, ok: true, value })
  } catch (error) {
    send({ id: request.id, ok: false, error: { message: errorMessage(error) } })
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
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
    let request: LibprocHelperRequest
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host writes this pipe, with frames built from LibprocHelperRequest
      request = JSON.parse(line) as LibprocHelperRequest
    } catch {
      continue
    }
    inflight += 1
    void handle(request).finally(() => {
      inflight -= 1
      exitIfDrained()
    })
  }
})
process.stdin.on('end', () => {
  stdinEnded = true
  exitIfDrained()
})
process.stdout.on('error', () => process.exit(0))
