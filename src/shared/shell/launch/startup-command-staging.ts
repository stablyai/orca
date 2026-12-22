/** Stage long/multiline launches on the PTY host: ready markers may precede raw mode, so MAX_CANON truncates long lines
 * (1024 bytes on macOS), and raw newlines submit early in bash 3.2. Self-delete scripts before starting the agent. */
import { randomBytes } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hasControlByte,
  TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
} from './startup-command-submission'
import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'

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
  /** Why staging failed, for the host's log. */
  failure?: string
}

// Only these shells preserve Orca’s portable quoting directly. Other shells use /bin/sh for nonplain Orca-built lines;
// user-authored commands retain their target shell’s syntax.
const STAGING_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish', 'ksh', 'mksh'])

// ksh sourcing loses the agent’s process group/Ctrl-Z; use /bin/sh for long launches (mksh conservatively follows).
const SOURCING_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish'])

// macOS zsh 5.9 can crash saving a history line near 32 KiB, so longer commands stay a sourced file.
const ZSH_LINE_MAX_BYTES = 8 * 1024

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

const stagedScript = (quotedPath: string, command: string): string =>
  `command rm -f -- ${quotedPath}\n${command}\n`

let staleSweepStarted = false

export function newStagedCommandPath(directory = tmpdir()): string {
  if (!staleSweepStarted) {
    staleSweepStarted = true
    // Crash cleanup must not delay launch.
    setTimeout(() => void sweepStaleStagedStartupCommands({ directory }), 0).unref?.()
  }
  return join(directory, `${STAGED_STARTUP_COMMAND_PREFIX}${randomBytes(8).toString('hex')}.sh`)
}

const longCommandPath = (path: string): string => path.replace(/\.sh$/, '-long.sh')

/** Write the command for a wrapped shell to run at its first prompt; `ps` shows env values and Linux caps them at 128 KiB. */
export async function writeStartupCommandForShell(
  path: string,
  command: string,
  shellPath: string
): Promise<boolean> {
  const options = { mode: 0o600, flag: 'wx' }
  let line = stripSubmitTerminator(command)
  try {
    if (stagingShellName(shellPath) === 'zsh' && encoder.encode(line).length > ZSH_LINE_MAX_BYTES) {
      const quotedPath = quoteStartupArg(longCommandPath(path), 'posix')
      await writeFile(longCommandPath(path), stagedScript(quotedPath, line), options)
      line = stagedScriptLine('zsh', quotedPath)
    }
    await writeFile(path, line, options)
    return true
  } catch {
    // A partly written file must not run beside the typed command.
    await reclaimStartupCommand(path)
    return false
  }
}

/** Take back a command its shell has not run; false when the shell took it. `unlink`, as `rm` can succeed for both. */
export async function reclaimStartupCommand(path: string): Promise<boolean> {
  try {
    await unlink(path)
    await rm(longCommandPath(path), { force: true })
    return true
  } catch {
    return false
  }
}

export function stageStartupCommand(args: {
  command: string
  shellPath: string | undefined
  orcaBuiltLine?: boolean
  platform?: NodeJS.Platform
  directory?: string
}): StartupCommandStaging {
  const platform = args.platform ?? process.platform
  if (!shouldStageStartupCommand({ ...args, platform })) {
    return { command: args.command, delivery: 'typed' }
  }
  const shellName = stagingShellName(args.shellPath)
  const scriptPath = newStagedCommandPath(args.directory)
  const quotedPath = quoteStartupArg(scriptPath, 'posix')
  try {
    // Unlink before the agent starts; the shell continues reading its open file.
    writeFileSync(scriptPath, stagedScript(quotedPath, stripSubmitTerminator(args.command)), {
      mode: 0o600,
      flag: 'wx'
    })
  } catch (error) {
    return {
      command: args.command,
      delivery: 'typed-after-stage-failed',
      failure: error instanceof Error ? error.message : String(error)
    }
  }
  return {
    command: stagedScriptLine(shellName, quotedPath),
    delivery: 'staged',
    scriptPath
  }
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

export function discardStagedStartupCommand(
  staging: Pick<StartupCommandStaging, 'scriptPath'> | undefined
): void {
  if (!staging?.scriptPath) {
    return
  }
  try {
    for (const path of [staging.scriptPath, longCommandPath(staging.scriptPath)]) {
      rmSync(path, { force: true })
    }
  } catch {
    // The age-gated sweep is the fallback.
  }
}

/** Age-gate crash cleanup so another instance’s fresh launch survives. */
export async function sweepStaleStagedStartupCommands(args: {
  directory?: string
  now?: number
}): Promise<void> {
  const directory = args.directory ?? tmpdir()
  const now = args.now ?? Date.now()
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(STAGED_STARTUP_COMMAND_PREFIX) || !name.endsWith('.sh')) {
      continue
    }
    const path = join(directory, name)
    try {
      if (now - (await stat(path)).mtimeMs > STAGED_STARTUP_COMMAND_STALE_MS) {
        await rm(path, { force: true })
      }
    } catch {
      // Raced another instance's sweep.
    }
  }
}
