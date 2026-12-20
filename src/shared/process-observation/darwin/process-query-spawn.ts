import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import {
  ProcessQueryError,
  STATUS_OK,
  decodePingBody,
  encodePingRequest,
  type DecodedResponseFrame
} from './process-query-protocol'

export type WorkerLaneOptions = {
  name: string
  resolveBinaryPath: () => Promise<string | null>
  maxAbandoned: number
  idleExitMs?: number
  helloTimeoutMs?: number
}

export type ProcessQueryWorkerLane = {
  request: (
    buildFrame: (reqId: number) => Buffer,
    timeoutMs: number
  ) => Promise<DecodedResponseFrame>
  abandonedCount: () => number
  dispose: () => void
}

const MINIMAL_HELPER_ENV: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C' }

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

export function destroyHelperChild(child: ChildProcess, kill: boolean): void {
  try {
    child.stdin?.destroy()
    child.stdout?.destroy()
    if (kill) {
      child.kill('SIGKILL')
    }
  } catch {
    /* ignore */
  }
  child.unref()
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
    throw new ProcessQueryError('unavailable', 'Failed to spawn orca-process-query', {
      cause: error
    })
  }
  if (!child.stdin || !child.stdout) {
    destroyHelperChild(child, true)
    throw new ProcessQueryError('unavailable', 'orca-process-query missing stdio pipes')
  }
  return child
}

export function attachHelperListeners(
  child: ChildProcess,
  isReady: () => boolean,
  onStdout: (chunk: Buffer) => void,
  onFailure: (error: ProcessQueryError) => void
): void {
  child.stdout?.on('data', onStdout)
  child.stdin?.on('error', () => onFailure(new ProcessQueryError('error', 'helper stdin error')))
  child.once('error', (error) =>
    onFailure(
      new ProcessQueryError(isReady() ? 'error' : 'unavailable', 'helper spawn error', {
        cause: error
      })
    )
  )
  child.once('exit', (code, signal) =>
    onFailure(
      new ProcessQueryError(
        isReady() ? 'error' : 'unavailable',
        `helper exited (${code}/${signal})`
      )
    )
  )
}
