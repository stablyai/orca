import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import {
  ProcessQueryError,
  STATUS_OK,
  type createFrameReader,
  decodePingBody,
  encodePingRequest,
  type DecodedResponseFrame
} from './process-query-protocol'

export type PendingLaneRequest = {
  reqId: number
  frame: Buffer
  timeoutMs: number
  beforeDispatch?: () => void
  onStall?: () => void
  resolve: (response: DecodedResponseFrame) => void
  reject: (error: Error) => void
}

export type ActiveLaneWorker = {
  generation: number
  child: ChildProcess
  ready: boolean
  reader: ReturnType<typeof createFrameReader>
}

export type WorkerLaneOptions = {
  name: string
  resolveBinaryPath: () => Promise<string | null>
  maxAbandoned: number
  idleExitMs?: number
  helloTimeoutMs?: number
}

export type ProcessQueryRequestOptions = {
  beforeDispatch?: () => void
  onStall?: () => void
}

export type ProcessQueryWorkerLane = {
  request: (
    buildFrame: (reqId: number) => Buffer,
    timeoutMs: number,
    options?: ProcessQueryRequestOptions
  ) => Promise<DecodedResponseFrame>
  abandonedCount: () => number
  isWarmingUp: () => boolean
  startingSince: () => number | null
  dispose: () => void
}

const MINIMAL_HELPER_ENV: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
export const SPAWN_SHORTAGE = 'the host could not start another process'
// The host is short of something: the same helper may start a moment later.
const TRANSIENT_SPAWN_CODES = new Set(['EMFILE', 'ENFILE', 'EAGAIN', 'ENOMEM'])

function isUnavailableSpawnError(error: unknown): boolean {
  return !(
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    TRANSIENT_SPAWN_CODES.has(error.code)
  )
}

function setStreamRef(stream: unknown, ref: boolean): void {
  if (typeof stream !== 'object' || stream === null) {
    return
  }
  if (ref && 'ref' in stream && typeof stream.ref === 'function') {
    stream.ref()
  } else if (!ref && 'unref' in stream && typeof stream.unref === 'function') {
    stream.unref()
  }
}

export function setHelperChildRef(child: ChildProcess, ref: boolean): void {
  if (ref) {
    child.ref()
  } else {
    child.unref()
  }
  setStreamRef(child.stdin, ref)
  setStreamRef(child.stdout, ref)
}

export function verifyHandshakeResponse(response: DecodedResponseFrame): void {
  if (response.status !== STATUS_OK) {
    throw new ProcessQueryError('unavailable', 'process-query handshake failed')
  }
  try {
    decodePingBody(response.body)
  } catch {
    throw new ProcessQueryError('unavailable', 'Invalid process-query handshake body')
  }
}

export function buildHandshakeFrame(reqId: number): Buffer {
  return encodePingRequest(reqId)
}

export function runWorkerHandshake(
  worker: ActiveLaneWorker,
  reqId: number,
  timeoutMs: number,
  dispatch: (worker: ActiveLaneWorker, req: PendingLaneRequest) => void,
  onInvalid: (error: ProcessQueryError) => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    dispatch(worker, {
      reqId,
      frame: buildHandshakeFrame(reqId),
      timeoutMs,
      resolve: (response) => {
        try {
          verifyHandshakeResponse(response)
          worker.ready = true
          resolve()
        } catch (error) {
          const pqErr =
            error instanceof ProcessQueryError
              ? error
              : new ProcessQueryError('unavailable', 'Invalid process-query handshake')
          onInvalid(pqErr)
          reject(pqErr)
        }
      },
      reject: (error) =>
        reject(
          error instanceof ProcessQueryError
            ? error
            : new ProcessQueryError('unavailable', 'handshake error', { cause: error })
        )
    })
  })
}

export function destroyHelperChild(child: ChildProcess, kill: boolean): void {
  try {
    child.stdin?.destroy()
    child.stdout?.destroy()
    if (kill && typeof child.pid === 'number' && child.pid > 0) {
      child.kill('SIGKILL')
    }
  } catch {
    /* ignore */
  }
  if (typeof child.pid === 'number' && child.pid > 0) {
    child.unref()
  }
}

export function spawnHelperChild(binaryPath: string): ChildProcess {
  let child: ChildProcess
  try {
    child = spawnProcess({
      program: binaryPath,
      args: [],
      cwd: '/',
      env: MINIMAL_HELPER_ENV,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore']
    })
  } catch (error) {
    throw new ProcessQueryError(
      isUnavailableSpawnError(error) ? 'unavailable' : 'error',
      'Failed to spawn orca-process-query',
      { cause: error }
    )
  }
  if (!child.stdin || !child.stdout) {
    // Absorb any async EMFILE/ENFILE spawn error event so it cannot crash the host process.
    child.once('error', () => {})
    destroyHelperChild(child, true)
    throw new ProcessQueryError('error', 'orca-process-query missing stdio pipes')
  }
  return child
}

export function attachHelperListeners(
  child: ChildProcess,
  _isReady: () => boolean,
  onStdout: (chunk: Buffer) => void,
  onFailure: (error: ProcessQueryError) => void
): void {
  child.stdout?.on('data', onStdout)
  child.stdout?.on('error', () => onFailure(new ProcessQueryError('error', 'helper stdout error')))
  child.stdin?.on('error', () => onFailure(new ProcessQueryError('error', 'helper stdin error')))
  child.once('error', (error) =>
    onFailure(
      new ProcessQueryError(
        isUnavailableSpawnError(error) ? 'unavailable' : 'error',
        isUnavailableSpawnError(error) ? 'helper spawn error' : SPAWN_SHORTAGE,
        { cause: error }
      )
    )
  )
  child.once('exit', (code, signal) =>
    onFailure(new ProcessQueryError('error', `helper exited (${code}/${signal})`))
  )
}
