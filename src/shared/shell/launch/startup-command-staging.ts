/** Stage long/multiline launches on the PTY host: ready markers may precede raw mode, so MAX_CANON truncates long lines
 * (1024 bytes on macOS), and raw newlines submit early in bash 3.2. Self-delete scripts before starting the agent. */
import { randomBytes } from 'node:crypto'
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hasControlByte,
  joinStartupCommandLines,
  TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
} from './startup-command-submission'
import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'
import type { StartupCommandDelivery } from '../../agent-launch/startup/codex-startup-delivery'
import { errorMessage } from '../../errors/error-message'

export const STAGED_STARTUP_COMMAND_PREFIX = 'orca-launch-'

/** Which delivery ran for a spawn's typed startup line, decided by the host that owns the PTY. */
export type StartupLineDelivery = 'typed' | 'staged' | 'typed-after-stage-failed'

/** Age past which a staged script is a crash leftover rather than another host's in-flight launch. */
export const STAGED_STARTUP_COMMAND_STALE_MS = 60 * 60 * 1000

export type StartupCommandStaging = {
  /** Typed command or short staged-script invocation. */
  command: string
  delivery: StartupLineDelivery
  /** Present while the script exists; the host unlinks it if the PTY exits before sourcing it. */
  scriptPath?: string
  /** The lines joined for a shell that never reported ready: an rc file may have exec'd one that cannot run the script. */
  joinedCommand?: string
  /** Why staging failed, for the host's log. */
  failure?: string
}

// Only these shells preserve Orca’s portable quoting directly. Other shells use /bin/sh for nonplain Orca-built lines;
// user-authored commands retain their target shell’s syntax.
const STAGING_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish', 'ksh', 'mksh'])

// ksh sourcing loses the agent’s process group/Ctrl-Z; use /bin/sh for long launches (mksh conservatively follows).
const SOURCING_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish'])

const encoder = new TextEncoder()

export function stagingShellName(shellPath: string | undefined): string | null {
  const name = shellPath?.split('/').pop()?.replace(/^-/, '').toLowerCase()
  return name && STAGING_SHELLS.has(name) ? name : null
}

export function stripSubmitTerminator(command: string): string {
  return command.replace(/(\r\n|\r|\n)$/, '')
}

export function shouldStageStartupCommand(args: {
  command: string
  shellPath: string | undefined
  platform: NodeJS.Platform
  /** An agent launch line Orca built with POSIX quoting, which sh can run in any shell. */
  orcaBuiltLine?: boolean
}): boolean {
  if (args.platform === 'win32') {
    return false
  }
  const shellName = stagingShellName(args.shellPath)
  const body = stripSubmitTerminator(args.command)
  const needsStaging =
    hasControlByte(body) || encoder.encode(body).byteLength > TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
  if (shellName === null) {
    // tcsh mutates backslashes/!! and nu rejects POSIX apostrophe escapes; type plain lines directly to retain foreground-job detection.
    return args.orcaBuiltLine === true && (needsStaging || /[!\\"`$]/.test(body))
  }
  return needsStaging && (SOURCING_SHELLS.has(shellName) || args.orcaBuiltLine === true)
}

function stagedScriptLine(shellName: string | null, quotedPath: string): string {
  if (shellName === 'fish') {
    // fish sourcing loses job control; eval preserves typed-line behavior.
    return `eval (string collect < ${quotedPath})`
  }
  return shellName !== null && SOURCING_SHELLS.has(shellName)
    ? `. ${quotedPath}`
    : `/bin/sh ${quotedPath}`
}

/** Sourcing leaves only the script line in history, so the script records the command for Up and Ctrl-R. */
function recordHistoryLine(shellName: string | null, command: string): string {
  const text = quoteStartupArg(command, 'posix')
  if (shellName === 'zsh') {
    // print -s skips the leading-space rule that typed lines follow.
    const ignoresSpace = command.startsWith(' ') ? '[[ -o hist_ignore_space ]] || ' : ''
    // An rc file may have exec'd fish, which rejects the whole script over an unknown builtin name.
    return `test -n "$ZSH_VERSION" && eval ${quoteStartupArg(`${ignoresSpace}builtin print -rs -- ${text}`, 'posix')}\n`
  }
  if (shellName === 'bash' || shellName === 'sh') {
    return `builtin history -s -- ${text} 2>/dev/null || true\n`
  }
  // fish never saves a typed line that starts with a space.
  if (shellName === 'fish' && !command.startsWith(' ')) {
    // A fish without `append` searches instead and prints the matches.
    return `builtin history append -- ${text} >/dev/null 2>&1\n`
  }
  return ''
}

let staleSweepStarted = false

export function stageStartupCommand(args: {
  command: string
  shellPath: string | undefined
  orcaBuiltLine?: boolean
  startupCommandDelivery?: StartupCommandDelivery
  /** Whether the host types an unstaged command as one bracketed paste. */
  bracketedPasteSafe: boolean
  platform?: NodeJS.Platform
  directory?: string
}): StartupCommandStaging {
  const platform = args.platform ?? process.platform
  // Without a script or a paste (ksh, tcsh, nu) the lines cannot arrive as one unit.
  const mayJoinLines =
    platform !== 'win32' && !args.orcaBuiltLine && args.startupCommandDelivery === 'shell-ready'
  const joinedCommand = mayJoinLines ? joinStartupCommandLines(args.command) : args.command
  const typedCommand = args.bracketedPasteSafe ? args.command : joinedCommand
  if (!shouldStageStartupCommand({ ...args, platform })) {
    return { command: typedCommand, delivery: 'typed' }
  }
  const directory = args.directory ?? tmpdir()
  if (!staleSweepStarted) {
    staleSweepStarted = true
    // Crash cleanup must not delay launch.
    setTimeout(() => sweepStaleStagedStartupCommands({ directory }), 0).unref?.()
  }
  const shellName = stagingShellName(args.shellPath)
  const scriptPath = join(
    directory,
    `${STAGED_STARTUP_COMMAND_PREFIX}${randomBytes(8).toString('hex')}.sh`
  )
  const quotedPath = quoteStartupArg(scriptPath, 'posix')
  const body = stripSubmitTerminator(args.command)
  const historyLine = args.orcaBuiltLine ? '' : recordHistoryLine(shellName, body)
  try {
    // Unlink before the agent starts; the shell continues reading its open file.
    writeFileSync(scriptPath, `command rm -f -- ${quotedPath}\n${historyLine}${body}\n`, {
      mode: 0o600,
      flag: 'wx'
    })
  } catch (error) {
    return {
      command: typedCommand,
      delivery: 'typed-after-stage-failed',
      failure: errorMessage(error)
    }
  }
  return {
    command: stagedScriptLine(shellName, quotedPath),
    delivery: 'staged',
    scriptPath,
    ...(shouldStageStartupCommand({ ...args, platform, command: joinedCommand })
      ? {}
      : { joinedCommand })
  }
}

/** The line to type once a shell has failed to report ready. */
export function takeStartupCommandForUnreadyShell(staging: StartupCommandStaging): string {
  if (staging.joinedCommand === undefined || !staging.scriptPath) {
    return staging.command
  }
  // The age-gated sweep is the fallback.
  void rm(staging.scriptPath, { force: true }).catch(() => {})
  return staging.joinedCommand
}

/** Explain fallback because the full typed line may leave the shell awaiting more input. */
export function startupStagingFailureNotice(staging: StartupCommandStaging): string | null {
  if (staging.failure === undefined) {
    return null
  }
  const reason = [...staging.failure]
    .map((char) => (char < ' ' || char === '\x7f' ? ' ' : char))
    .join('')
  return `\r\n[orca] Could not stage the launch command (${reason}); typed it in full. If the shell shows quote> or waits for more input, press Ctrl-C and launch again.\r\n`
}

export function discardStagedStartupCommand(staging: StartupCommandStaging | undefined): void {
  if (!staging?.scriptPath) {
    return
  }
  try {
    rmSync(staging.scriptPath, { force: true })
  } catch {
    // The age-gated sweep is the fallback.
  }
}

/** Age-gate crash cleanup so another instance’s fresh launch survives. */
export function sweepStaleStagedStartupCommands(args: { directory?: string; now?: number }): void {
  const directory = args.directory ?? tmpdir()
  const now = args.now ?? Date.now()
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(STAGED_STARTUP_COMMAND_PREFIX) || !name.endsWith('.sh')) {
      continue
    }
    const path = join(directory, name)
    try {
      if (now - statSync(path).mtimeMs > STAGED_STARTUP_COMMAND_STALE_MS) {
        rmSync(path, { force: true })
      }
    } catch {
      // Raced another instance's sweep.
    }
  }
}
