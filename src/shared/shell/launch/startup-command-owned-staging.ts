import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type Stats
} from 'node:fs'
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
  cleanup(): 'removed' | 'missing' | 'unknown'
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
export function stageOwnedStartupCommand(args: {
  command: string
  shellPath: string
  directory: string
}): OwnedStartupCommand {
  const shellName = stagingShellName(args.shellPath)
  if ((shellName !== 'bash' && shellName !== 'zsh') || args.command.includes('\0')) {
    throw failure()
  }
  const submission = buildStartupCommandSubmission(args.command, { bracketedPasteSafe: true })
  if (
    !shouldStageStartupCommand({ ...args, platform: 'darwin', orcaBuiltLine: true }) &&
    Buffer.byteLength(submission) <= TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
  ) {
    return { submission, delivery: 'typed', cleanup: () => 'missing' }
  }
  let directoryIdentity: Stats
  try {
    directoryIdentity = lstatSync(args.directory)
    if (
      !directoryIdentity.isDirectory() ||
      directoryIdentity.uid !== process.getuid?.() ||
      (directoryIdentity.mode & 0o077) !== 0 ||
      realpathSync(args.directory) !== resolve(args.directory)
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
  let fd: number | undefined
  let cleanupResult: ReturnType<OwnedStartupCommand['cleanup']> | undefined
  const cleanup: OwnedStartupCommand['cleanup'] = () => {
    if (cleanupResult !== undefined) {
      return cleanupResult
    }
    let result: ReturnType<OwnedStartupCommand['cleanup']> = 'unknown'
    try {
      if (fileIdentity && fd !== undefined) {
        const held = fstatSync(fd)
        if (held.nlink === 0) {
          result = 'missing'
        } else if (sameFile(lstatSync(args.directory), directoryIdentity)) {
          const current = lstatSync(scriptPath)
          if (current.isFile() && current.nlink === 1 && sameFile(current, fileIdentity)) {
            unlinkSync(scriptPath)
            result = 'removed'
          }
        }
      }
    } catch {
      // Missing names do not prove deletion: the owned inode may have been moved.
    } finally {
      if (fd !== undefined) {
        const closing = fd
        fd = undefined
        try {
          closeSync(closing)
        } catch {
          result = 'unknown'
        }
      }
    }
    cleanupResult = result
    return result
  }
  try {
    fd = openSync(
      scriptPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    )
    fileIdentity = fstatSync(fd)
    if (
      !fileIdentity.isFile() ||
      fileIdentity.nlink !== 1 ||
      fileIdentity.uid !== process.getuid?.() ||
      (fileIdentity.mode & 0o077) !== 0
    ) {
      throw failure()
    }
    writeFileSync(fd, stagedScriptContents(args.command, quotedPath, true), 'utf8')
    const current = lstatSync(scriptPath)
    if (
      !sameFile(current, fileIdentity) ||
      !current.isFile() ||
      current.nlink !== 1 ||
      !sameFile(lstatSync(args.directory), directoryIdentity)
    ) {
      throw failure()
    }
  } catch {
    throw new OwnedStartupStagingError(fd === undefined ? 'missing' : cleanup())
  }
  return { submission: stagedSubmission, delivery: 'staged', scriptPath, cleanup }
}
