import { randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  hasControlByte,
  TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
} from '../../agent-launch/startup/startup-line-prompt-carry'
import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'
import {
  shouldStageStartupCommand,
  stagedScriptContents,
  stagedScriptLine,
  stagingShellName
} from './startup-command-staging'
import { buildStartupCommandSubmission } from './startup-command-submission'

export type OwnedStartupCommand = {
  submission: string
  delivery: 'typed' | 'staged'
  scriptPath?: string
  cleanup(): Promise<'removed' | 'missing' | 'unknown'>
}

export class OwnedStartupStagingError extends Error {
  constructor(readonly cleanupStatus: 'missing' | 'removed' | 'unknown' = 'missing') {
    super('worker_lifecycle_startup_staging_failed')
  }
}

const failure = () => new OwnedStartupStagingError()
const sameFile = (left: Stats, right: Stats): boolean =>
  left.dev === right.dev && left.ino === right.ino && left.uid === right.uid

/** directory is the broker's private directory beneath the launch's already custody-checked root. */
export async function stageOwnedStartupCommand(args: {
  command: string
  shellPath: string
  directory: string
  isCurrent(): boolean
}): Promise<OwnedStartupCommand> {
  const assertCurrent = () => {
    if (!args.isCurrent()) {
      throw failure()
    }
  }
  assertCurrent()
  const shellName = stagingShellName(args.shellPath)
  if ((shellName !== 'bash' && shellName !== 'zsh') || args.command.includes('\0')) {
    throw failure()
  }
  const submission = buildStartupCommandSubmission(args.command, { bracketedPasteSafe: true })
  if (
    !shouldStageStartupCommand({ ...args, platform: 'darwin', orcaBuiltLine: true }) &&
    Buffer.byteLength(submission) <= TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
  ) {
    return { submission, delivery: 'typed', cleanup: async () => 'missing' }
  }
  let directoryIdentity: Stats
  try {
    directoryIdentity = await lstat(args.directory)
    assertCurrent()
    const canonical = await realpath(args.directory)
    assertCurrent()
    if (
      !directoryIdentity.isDirectory() ||
      directoryIdentity.uid !== process.getuid?.() ||
      (directoryIdentity.mode & 0o077) !== 0 ||
      canonical !== resolve(args.directory)
    ) {
      throw failure()
    }
  } catch {
    throw failure()
  }
  // Separate namespace: ordinary age-based startup sweep never owns these files.
  const scriptPath = join(args.directory, `.start-${randomBytes(8).toString('hex')}.sh`)
  const quotedPath = quoteStartupArg(scriptPath, 'posix')
  const stagedSubmission = buildStartupCommandSubmission(stagedScriptLine(shellName, quotedPath), {
    bracketedPasteSafe: false
  })
  if (
    hasControlByte(quotedPath) ||
    Buffer.byteLength(stagedSubmission) > TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
  ) {
    throw failure()
  }
  let fileIdentity: Stats | undefined
  let file: FileHandle | undefined
  let cleanupPromise: ReturnType<OwnedStartupCommand['cleanup']> | undefined
  const cleanup: OwnedStartupCommand['cleanup'] = () => {
    cleanupPromise ??= (async () => {
      let result: Awaited<ReturnType<OwnedStartupCommand['cleanup']>> = 'unknown'
      try {
        if (fileIdentity && file) {
          const held = await file.stat()
          if (held.nlink === 0) {
            result = 'missing'
          } else if (sameFile(await lstat(args.directory), directoryIdentity)) {
            const current = await lstat(scriptPath)
            if (current.isFile() && current.nlink === 1 && sameFile(current, fileIdentity)) {
              await unlink(scriptPath)
              result = 'removed'
            }
          }
        }
      } catch {
        // Missing names do not prove deletion: the owned inode may have been moved.
      } finally {
        if (file) {
          const closing = file
          file = undefined
          try {
            await closing.close()
          } catch {
            result = 'unknown'
          }
        }
      }
      return result
    })()
    return cleanupPromise
  }
  try {
    file = await open(
      scriptPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    )
    if (!args.isCurrent()) {
      // Identify the exclusively created inode solely for cancellation cleanup.
      fileIdentity = await file.stat()
      throw failure()
    }
    fileIdentity = await file.stat()
    assertCurrent()
    if (
      !fileIdentity.isFile() ||
      fileIdentity.nlink !== 1 ||
      fileIdentity.uid !== process.getuid?.() ||
      (fileIdentity.mode & 0o077) !== 0
    ) {
      throw failure()
    }
    await file.writeFile(stagedScriptContents(args.command, quotedPath, true), 'utf8')
    assertCurrent()
    const current = await lstat(scriptPath)
    assertCurrent()
    const parent = await lstat(args.directory)
    assertCurrent()
    if (
      !sameFile(current, fileIdentity) ||
      !current.isFile() ||
      current.nlink !== 1 ||
      !sameFile(parent, directoryIdentity)
    ) {
      throw failure()
    }
  } catch {
    throw new OwnedStartupStagingError(file === undefined ? 'missing' : await cleanup())
  }
  return { submission: stagedSubmission, delivery: 'staged', scriptPath, cleanup }
}
