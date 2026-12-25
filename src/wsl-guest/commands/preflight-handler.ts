import { execFile } from 'node:child_process'
import { homedir, userInfo } from 'node:os'
import {
  readPolytokenProfile,
  resolvePolytokenHookDirectory
} from '../../main/agent-hooks/installation/agent-home-login-shell'
import { promisify } from 'node:util'
import path, { win32 } from 'node:path'
import type { RelayDispatcher } from '../transport/publication/dispatcher'
import { buildRelayCommandEnv } from './relay-command-env'
import { isWindowsPwshInstalledAsync } from '../../main/providers/shell-launch/windows/powershell-launch-async'
import { isWslAvailableAsync } from '../../main/wsl/discovery/wsl-availability'
import { listWslDistrosAsync } from '../../main/wsl/discovery/distro-catalog'
import { isGitBashAvailable } from '../../main/pty/shell-startup/git-bash'
import { buildPosixCommandPathLookupScript } from '../../shared/shell/command-resolution/posix-command-path-lookup'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { runProcess } from '@orca/process-host'

const execFileAsync = promisify(execFile)

type CommandLookupSpec = {
  file: string
  args: string[]
  windowsHide?: true
}

type AgentDetectionRuntime = NodeJS.Platform | 'wsl'

type AgentDetectionCommand = {
  id: string
  cmd: string
  reportVersion?: true
  requiredCommands?: readonly string[]
  unsupportedRuntimes?: readonly AgentDetectionRuntime[]
}

const SUPPORTED_POSIX_SHELLS = new Set(['sh', 'dash', 'bash', 'zsh', 'fish'])
const CONSERVATIVE_SYSTEM_SHELL_DIRS = new Set(['/bin', '/usr/bin'])
const AGENT_PATH_PREFIX = '__ORCA_AGENT_PATH__'

export class PreflightHandler {
  constructor(private readonly dispatcher: RelayDispatcher) {
    this.registerHandlers()
  }

  private registerHandlers(): void {
    this.dispatcher.onRequest('preflight.detectAgents', (p) => this.detectAgents(p))
    this.dispatcher.onRequest('preflight.detectWindowsTerminalCapabilities', () =>
      this.detectWindowsTerminalCapabilities()
    )
  }

  // Why: client-supplied commands keep the relay independent of the agent catalog.
  private async detectAgents(params: Record<string, unknown>): Promise<{
    agents: string[]
    versions?: Record<string, string>
    polytokenConfigDir?: string
  }> {
    const commands = params.commands as AgentDetectionCommand[]
    if (!Array.isArray(commands)) {
      return { agents: [] }
    }
    const probeCommands = [
      ...new Set(
        commands.flatMap((command) =>
          isDetectionUnsupportedInRuntime(command, process.platform)
            ? []
            : [command.cmd, ...(command.requiredCommands ?? [])]
        )
      )
    ]

    const commandPaths = await resolveCommandPathsForRelay(probeCommands)
    const detectedCommands = commands.filter(
      (command) =>
        !isDetectionUnsupportedInRuntime(command, process.platform) &&
        commandPaths.has(command.cmd) &&
        (command.requiredCommands ?? []).every((required) => commandPaths.has(required))
    )
    const versions: Record<string, string> = {}
    for (const command of detectedCommands) {
      if (
        command.id !== 'claude' ||
        command.reportVersion !== true ||
        versions.claude !== undefined
      ) {
        continue
      }
      const executablePath = commandPaths.get(command.cmd)
      if (!executablePath) {
        continue
      }
      const version = await probeCommandVersion(executablePath)
      if (version) {
        versions[command.id] = version
      }
    }

    const agents = [...new Set(detectedCommands.map(({ id }) => id))]
    let polytokenConfigDir: string | undefined
    if (agents.includes('polytoken') && process.platform !== 'win32') {
      const shell = pickTrustedPosixShell(process.env, resolveAccountLoginShell())
      const profile = shell ? await readPolytokenProfile(shell, getShellCommandMode(shell)) : null
      polytokenConfigDir =
        resolvePolytokenHookDirectory(profile, params.polytokenConfigEnv, homedir()) ?? undefined
    }
    return {
      agents,
      ...(polytokenConfigDir ? { polytokenConfigDir } : {}),
      ...(Object.keys(versions).length > 0 ? { versions } : {})
    }
  }

  private async detectWindowsTerminalCapabilities(): Promise<{
    wslAvailable: boolean
    wslDistros: string[]
    pwshAvailable: boolean
    gitBashAvailable: boolean
    hostPlatform: NodeJS.Platform | null
  }> {
    const [wslAvailable, pwshAvailable, gitBashAvailable] = await Promise.all([
      isWslAvailableAsync().catch(() => false),
      isWindowsPwshInstalledAsync().catch(() => false),
      Promise.resolve(isGitBashAvailable()).catch(() => false)
    ])
    const wslDistros = wslAvailable ? await listWslDistrosAsync().catch(() => []) : []
    return {
      wslAvailable,
      wslDistros,
      pwshAvailable,
      gitBashAvailable,
      hostPlatform: process.platform
    }
  }

  // SSH exec lacks shell startup env; probe the configured shell so agent lookup matches interactive terminals.
  // Native Windows OpenSSH has no POSIX shell; use where.exe there.
}

async function probeCommandVersion(executablePath: string): Promise<string | null> {
  try {
    const env = buildRelayCommandEnv(process.env, process.platform)
    const pathKey = process.platform === 'win32' && env.Path !== undefined ? 'Path' : 'PATH'
    const executableDir = path.dirname(executablePath)
    const inheritedPath = env[pathKey]
    const result = await runProcess({
      program: executablePath,
      args: ['--version'],
      env: {
        ...env,
        [pathKey]: inheritedPath
          ? `${executableDir}${path.delimiter}${inheritedPath}`
          : executableDir
      },
      // Why: a CLI wrapper that never exits keeps its children alive after a root-only kill.
      terminationBarrier: true,
      timeoutMs: 5_000,
      maxOutputBytes: 4_096
    })
    if (result.code !== 0) {
      return null
    }
    const output = `${result.stdout}\n${result.stderr}`.trim()
    return output.length > 0 ? output : null
  } catch {
    return null
  }
}

function isDetectionUnsupportedInRuntime(
  command: AgentDetectionCommand,
  runtime: AgentDetectionRuntime
): boolean {
  return command.unsupportedRuntimes?.includes(runtime) === true
}

async function resolveCommandPathsForRelay(
  commands: readonly string[]
): Promise<Map<string, string>> {
  if (process.platform === 'win32') {
    return resolveWindowsCommandPaths(commands)
  }
  const resolvedPaths = new Map<string, string>()
  const trustedShell = pickTrustedPosixShell(process.env, resolveAccountLoginShell())
  // The inherited-PATH shell covers whatever the login shell missed or never reached.
  for (const shell of new Set([trustedShell ?? '/bin/sh', '/bin/sh'])) {
    const pending = commands.filter((command) => !resolvedPaths.has(command))
    if (pending.length === 0) {
      break
    }
    const output = await runCommandLookup(buildPosixCommandLookupSpec(pending, shell))
    for (const [command, resolvedPath] of parsePosixCommandPaths(output)) {
      if (!resolvedPaths.has(command)) {
        resolvedPaths.set(command, resolvedPath)
      }
    }
  }
  return resolvedPaths
}

async function resolveWindowsCommandPaths(
  commands: readonly string[]
): Promise<Map<string, string>> {
  const resolvedPaths = new Map<string, string>()
  await Promise.all(
    commands.map(async (command) => {
      const output = await runCommandLookup({
        file: 'where.exe',
        args: [command],
        windowsHide: true
      })
      const resolvedPath = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => win32.isAbsolute(line))
      if (resolvedPath) {
        resolvedPaths.set(command, resolvedPath)
      }
    })
  )
  return resolvedPaths
}

async function runCommandLookup(spec: CommandLookupSpec): Promise<string> {
  try {
    const { stdout } = await execFileAsync(spec.file, spec.args, {
      encoding: 'utf-8',
      env: buildRelayCommandEnv(process.env, process.platform),
      timeout: 5000,
      ...(spec.windowsHide ? { windowsHide: true } : {})
    })
    return stdout
  } catch (error) {
    // Why: one slow or failing login shell must not discard the commands it already found.
    return process.platform !== 'win32' &&
      error instanceof Error &&
      'stdout' in error &&
      typeof error.stdout === 'string'
      ? error.stdout
      : ''
  }
}

function parsePosixCommandPaths(output: string): [command: string, resolvedPath: string][] {
  // Dropping the last piece ignores a line cut short by a timeout.
  return output
    .split('\n')
    .slice(0, -1)
    .flatMap((rawLine): [string, string][] => {
      const line = rawLine.trim()
      const separatorIndex = line.indexOf('\t')
      if (!line.startsWith(AGENT_PATH_PREFIX) || separatorIndex === -1) {
        return []
      }
      const command = line.slice(AGENT_PATH_PREFIX.length, separatorIndex)
      const resolvedPath = line.slice(separatorIndex + 1)
      return path.isAbsolute(resolvedPath) ? [[command, resolvedPath]] : []
    })
}

function buildPosixCommandLookupSpec(
  commands: readonly string[],
  shell: string
): CommandLookupSpec {
  const script = buildShCommandLookupScript(commands)
  const shellName = path.posix.basename(shell).toLowerCase()
  if (shellName === 'fish' || shellName === 'zsh') {
    // Why: these only supply their login PATH; the walk's Windows-mount skip needs POSIX word splitting.
    const quote = shellName === 'fish' ? fishQuote : quotePosixShell
    return { file: shell, args: ['-ilc', `exec /bin/sh -c ${quote(script)}`] }
  }
  return { file: shell, args: [getShellCommandMode(shell), script] }
}

function buildShCommandLookupScript(commands: readonly string[]): string {
  // Why: login shells may define aliases or functions that mask the PATH executable.
  return [
    // A startup banner without a trailing newline would swallow the first result.
    `printf '\\n'`,
    `for _orca_agent_command in ${commands.map(quotePosixShell).join(' ')}; do`,
    // Skip Windows-mount shims appended by WSL, matching host-side guest-agent detection.
    buildPosixCommandPathLookupScript(
      { kind: 'shell-variable', name: '_orca_agent_command' },
      { skipWindowsMountDirs: true }
    ),
    'if [ -n "$resolved" ]; then',
    `printf '${AGENT_PATH_PREFIX}%s\\t%s\\n' "$_orca_agent_command" "$resolved"`,
    'fi',
    'done'
  ].join('\n')
}

function resolveAccountLoginShell(): string | null {
  try {
    return userInfo().shell ?? null
  } catch {
    return null
  }
}

function pickTrustedPosixShell(
  env: NodeJS.ProcessEnv,
  accountLoginShell: string | null
): string | null {
  const shell = env.SHELL
  if (!shell || !path.posix.isAbsolute(shell)) {
    return null
  }
  const shellName = path.posix.basename(shell).toLowerCase()
  if (!SUPPORTED_POSIX_SHELLS.has(shellName)) {
    return null
  }
  if (accountLoginShell) {
    return shell === accountLoginShell ? shell : null
  }
  return CONSERVATIVE_SYSTEM_SHELL_DIRS.has(path.posix.dirname(shell)) ? shell : null
}

function getShellCommandMode(shell: string): '-lc' | '-ilc' {
  const shellName = path.posix.basename(shell).toLowerCase()
  // Use interactive login startup for bash/zsh/fish package-manager paths; sh/dash may support only login mode.
  return shellName === 'sh' || shellName === 'dash' ? '-lc' : '-ilc'
}

// Fish single quotes treat only `\\` and `\'` as escapes.
function fishQuote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}
