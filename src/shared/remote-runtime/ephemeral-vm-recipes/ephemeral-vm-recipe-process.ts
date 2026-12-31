import { quoteCmdDoubleQuoted, quotePosixShell } from '../../shell/launch/shell-argument-quoting'
import { overlayEnvironmentKeepingNames } from '../../shell/launch/environment-overlay'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { endSubprocessStdin } from '../../process-streams/subprocess-stdin-write'
import type { EphemeralVmRecipeContext } from './ephemeral-vm-recipe-runner'
import { buildRecipeInheritedEnv } from './ephemeral-vm-recipe-env'
import { admitProcessTreeKill } from '@orca/process-host/process-tree-kill-gate'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { GrowingByteBuffer } from '@orca/process-host/growing-byte-buffer'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { deleteEnvKeys } from '../../runtime/install-sibling-require'
import { removeWslEnvKeys } from '../../shell/wsl/wsl-env'

const DEFAULT_MAX_CAPTURE_BYTES = 1024 * 1024
const CANCEL_FORCE_KILL_DELAY_MS = 5_000

export type ProcessRunResult = {
  stdout: string
  stderr: string
  stdoutTruncated?: true
  stderrTruncated?: true
  exitCode: number | null
  signal: NodeJS.Signals | null
  aborted?: true
  timedOut?: true
}

export function quoteShellToken(value: string): string {
  if (process.platform === 'win32') {
    // Displayed cleanup tokens must paste into cmd.exe: ^ stays literal inside double quotes; double embedded quotes.
    return quoteCmdDoubleQuoted(value)
  }
  return quotePosixShell(value)
}

export async function runRecipeCommand(args: {
  command: string
  repoPath: string
  context: EphemeralVmRecipeContext
  mode: 'create' | 'suspend' | 'resume' | 'destroy'
  resultSchemaVersion: 1 | 2
  stdin?: string
  env?: NodeJS.ProcessEnv
  envToDelete?: readonly string[]
  /** When set, only these (plus a safe base set) of Orca's own variables reach the script. */
  passEnv?: readonly string[]
  maxCaptureBytes?: number
  signal?: AbortSignal
  /** Wall-clock limit; on expiry the process tree is stopped like a cancel and the result has timedOut. */
  timeoutMs?: number
  /** Called once the OS reports the process started (never when spawning fails or is skipped). */
  onSpawn?: () => void
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
  spawnCommand?: typeof spawn
}): Promise<ProcessRunResult> {
  const maxBytes = clampRecipeCaptureBytes(args.maxCaptureBytes)
  const spawnCommand = args.spawnCommand ?? spawn

  if (args.signal?.aborted) {
    // Why: a step cancelled before it starts must not launch anything.
    return { stdout: '', stderr: '', exitCode: null, signal: null, aborted: true }
  }
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn without a stdio option always pipes stdin/stdout/stderr.
      child = spawnCommand(args.command, {
        cwd: args.repoPath,
        detached: process.platform !== 'win32',
        env: buildRecipeEnv(args, args.mode, args.context, args.resultSchemaVersion),
        shell: true,
        windowsHide: true
      }) as ChildProcessWithoutNullStreams
    } catch (error) {
      reject(error)
      return
    }

    const stdout = new GrowingByteBuffer()
    const stderr = new GrowingByteBuffer()
    let stdoutTruncated = false
    let stderrTruncated = false
    let settled = false
    // First reason wins so a cancel racing the deadline is reported as whichever stopped it.
    let stopReason: 'aborted' | 'timedOut' | undefined
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const stopFlag = (): Pick<ProcessRunResult, 'aborted' | 'timedOut'> =>
      stopReason === 'aborted'
        ? { aborted: true }
        : stopReason === 'timedOut'
          ? { timedOut: true }
          : {}
    const settle = (): void => {
      settled = true
      clearTimeout(forceKillTimer)
      clearTimeout(deadlineTimer)
      args.signal?.removeEventListener('abort', abort)
    }
    const finish = (result: Omit<ProcessRunResult, 'stdout' | 'stderr'>): void => {
      if (settled) {
        return
      }
      settle()
      resolve({
        stdout: takeRetainedTail(stdout),
        stderr: takeRetainedTail(stderr),
        ...(stdoutTruncated ? { stdoutTruncated: true } : {}),
        ...(stderrTruncated ? { stderrTruncated: true } : {}),
        ...result
      })
    }
    const fail = (error: Error): void => {
      if (settled) {
        return
      }
      settle()
      stdout.clear()
      stderr.clear()
      reject(error)
    }
    const stop = (reason: 'aborted' | 'timedOut'): void => {
      if (settled || stopReason) {
        return
      }
      stopReason = reason
      clearTimeout(deadlineTimer)
      forceKillTimer = setTimeout(() => {
        if (settled) {
          return
        }
        killRecipeProcess(child, true)
        finish({ exitCode: null, signal: null, ...stopFlag() })
        child.stdin.destroy()
        child.stdout.destroy()
        child.stderr.destroy()
        child.unref()
      }, CANCEL_FORCE_KILL_DELAY_MS)
      forceKillTimer.unref()
      killRecipeProcess(child)
    }
    const abort = (): void => stop('aborted')

    // Keep retained output as raw bytes; StringDecoder matches setEncoding’s per-stream callback character boundaries.
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    const capture = (
      buffer: GrowingByteBuffer,
      decoder: StringDecoder,
      chunk: Buffer,
      forward: ((chunk: string) => void) | undefined
    ): void => {
      if (!settled) {
        buffer.appendRetainedSuffix(chunk, maxBytes)
      }
      if (!forward) {
        return
      }
      const decoded = decoder.write(chunk)
      if (decoded.length > 0) {
        forward(decoded)
      }
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutTruncated ||= stdout.byteLength + chunk.byteLength > maxBytes
      capture(stdout, stdoutDecoder, chunk, args.onStdout)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTruncated ||= stderr.byteLength + chunk.byteLength > maxBytes
      capture(stderr, stderrDecoder, chunk, args.onStderr)
    })
    // setEncoding flushes its decoder at end-of-stream; keep that final replacement character.
    child.stdout.on('end', () => flushDecoder(stdoutDecoder, args.onStdout))
    child.stderr.on('end', () => flushDecoder(stderrDecoder, args.onStderr))
    if (args.onSpawn) {
      child.once('spawn', args.onSpawn)
    }
    child.on('error', (error) => {
      fail(error)
    })
    child.on('close', (exitCode, signal) => {
      finish({ exitCode, signal, ...stopFlag() })
    })

    if (args.signal?.aborted) {
      abort()
    } else {
      args.signal?.addEventListener('abort', abort, { once: true })
      if (args.timeoutMs !== undefined && args.timeoutMs > 0) {
        deadlineTimer = setTimeout(() => stop('timedOut'), args.timeoutMs)
        deadlineTimer.unref()
      }
    }

    endSubprocessStdin(child.stdin, args.stdin ?? '')
  })
}

/** No production caller overrides the cap, so odd values are clamped rather than coerced per chunk. */
function clampRecipeCaptureBytes(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) {
    return DEFAULT_MAX_CAPTURE_BYTES
  }
  if (value <= 0) {
    return 0
  }
  const floored = Math.floor(value)
  return Number.isSafeInteger(floored) ? floored : DEFAULT_MAX_CAPTURE_BYTES
}

// Retention cuts on a byte boundary, so drop the partial sequence the old per-chunk trim removed.
function takeRetainedTail(buffer: GrowingByteBuffer): string {
  const bytes = buffer.takeBuffer()
  let start = 0
  while (start < bytes.byteLength && (bytes[start]! & 0xc0) === 0x80) {
    start += 1
  }
  return bytes.toString('utf8', start)
}

function flushDecoder(
  decoder: StringDecoder,
  forward: ((chunk: string) => void) | undefined
): void {
  const trailing = decoder.end()
  if (trailing.length > 0) {
    forward?.(trailing)
  }
}

/** Exported for the refusal-fallback test; the abort path is otherwise unreachable. */
export function killRecipeProcess(child: ChildProcessWithoutNullStreams, force = false): void {
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  if (process.platform === 'win32') {
    // cmd.exe /c wraps recipes; child.kill alone orphans cloud/provisioning children, so taskkill /T walks the tree.
    if (child.pid) {
      if (
        childProcessHasExited(child) ||
        !admitProcessTreeKill({
          pid: child.pid,
          site: 'ephemeral-vm-recipe',
          scope: 'win-taskkill-tree'
        })
      ) {
        child.kill(signal)
        return
      }
      const killer = spawn(
        windowsSystem32Binary('taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        {
          windowsHide: true,
          stdio: 'ignore'
        }
      )
      killer.on('error', () => child.kill(signal))
      return
    }
    child.kill(signal)
    return
  }
  if (child.pid) {
    try {
      // Recipes run through a shell; kill the process group so shell children do not linger.
      process.kill(-child.pid, signal)
      return
    } catch {
      // Fall back to killing the direct child if the process group is already gone.
    }
  }
  child.kill(signal)
}

function buildRecipeEnv(
  {
    env,
    passEnv,
    envToDelete
  }: { env?: NodeJS.ProcessEnv; passEnv?: readonly string[]; envToDelete?: readonly string[] },
  mode: 'create' | 'suspend' | 'resume' | 'destroy',
  context: EphemeralVmRecipeContext,
  resultSchemaVersion: 1 | 2
): NodeJS.ProcessEnv {
  const childEnv = {
    // Why: without passEnv recipes keep inheriting everything; provider CLIs and git auth rely on it.
    ...overlayEnvironmentKeepingNames(buildRecipeInheritedEnv(process.env, passEnv), env),
    ORCA_VM_MODE: mode,
    ORCA_VM_INSTANCE_ID: context.instanceId ?? '',
    ORCA_RECIPE_ID: context.recipeId,
    ORCA_PROJECT_ID: context.projectId ?? '',
    ORCA_WORKSPACE_ID: context.workspaceId ?? '',
    ORCA_WORKSPACE_NAME: context.workspaceName ?? '',
    ORCA_REPO_PATH: context.repoPath,
    ORCA_REPO_URL: context.repoUrl ?? '',
    ORCA_REPO_BRANCH: context.branch ?? '',
    ORCA_REPO_REF: context.ref ?? '',
    ORCA_REPO_REF_HEAD: context.expectedRefHead ?? '',
    ORCA_RECIPE_RESULT_SCHEMA_VERSION: String(resultSchemaVersion),
    ORCA_VERSION: context.orcaVersion ?? ''
  }
  deleteEnvKeys(childEnv, envToDelete ?? [])
  if (process.platform === 'win32') {
    removeWslEnvKeys(childEnv, envToDelete ?? [])
  }
  return childEnv
}
