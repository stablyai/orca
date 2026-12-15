import { execFile } from 'node:child_process'
import { homedir, userInfo } from 'node:os'
import { promisify } from 'node:util'
import path, { win32 } from 'node:path'
import type { RelayDispatcher } from '../transport/publication/dispatcher'
import {
  buildRelayCommandEnv,
  buildRelayShCommandLookupScript,
  mergeRelayLoginEnv,
  parseRelayLoginEnv
} from './relay-command-env'
import { isWindowsPwshInstalledAsync } from '../../main/providers/shell-launch/windows/powershell-launch-async'
import { isWslAvailableAsync } from '../../main/wsl/discovery/wsl-availability'
import { listWslDistrosAsync } from '../../main/wsl/discovery/distro-catalog'
import { isGitBashAvailable } from '../../main/pty/shell-startup/git-bash'
import { isActiveVersionManagerShimCandidate } from '../../shared/shell/command-resolution/version-manager-shims'
import { runProcess } from '@orca/process-host'

const execFileAsync = promisify(execFile)

type CommandLookupSpec = {
  file: string
  args: string[]
  windowsHide?: true
}

type RelayCommandLookupOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  accountLoginShell?: string | null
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
const AGENT_ENV_PREFIX = '__ORCA_AGENT_ENV__'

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

    const baseEnv = buildRelayCommandEnv(process.env, process.platform)
    const results = await Promise.all(
      probeCommands.map(async (cmd) => {
        const hit = await resolveCommandPathAndEnvForRelay(cmd)
        if (!hit) {
          return { cmd, executablePath: null }
        }
        const env = mergeRelayLoginEnv(baseEnv, hit.env)
        let executablePath: string | null = null
        for (const candidate of hit.paths) {
          if (await isActiveVersionManagerShimCandidate(candidate, { env, cwd: homedir() })) {
            executablePath = candidate
            break
          }
        }
        return { cmd, executablePath }
      })
    )
    const foundCommands = new Set(
      results.filter((result) => result.executablePath !== null).map(({ cmd }) => cmd)
    )
    const detectedCommands = commands.filter(
      (command) =>
        !isDetectionUnsupportedInRuntime(command, process.platform) &&
        foundCommands.has(command.cmd) &&
        (command.requiredCommands ?? []).every((required) => foundCommands.has(required))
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
      const executablePath = results.find((result) => result.cmd === command.cmd)?.executablePath
      if (!executablePath) {
        continue
      }
      const version = await probeCommandVersion(executablePath)
      if (version) {
        versions[command.id] = version
      }
    }

    return {
      agents: [...new Set(detectedCommands.map(({ id }) => id))],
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

export function buildCommandLookupSpecs(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  accountLoginShell?: string | null
): CommandLookupSpec[] {
  if (platform === 'win32') {
    return [{ file: 'where.exe', args: [command], windowsHide: true }]
  }
  const trustedShell = pickTrustedPosixShell(
    env,
    resolveAccountLoginShell(platform, accountLoginShell)
  )
  const specs: CommandLookupSpec[] = []

  if (trustedShell) {
    specs.push(buildPosixCommandLookupSpec(command, trustedShell))
  }

  const inheritedPathSpec = buildPosixCommandLookupSpec(command, '/bin/sh')
  if (!trustedShell || trustedShell !== inheritedPathSpec.file) {
    specs.push(inheritedPathSpec)
  }

  return specs
}

export async function isCommandOnPathForRelay(
  command: string,
  options: RelayCommandLookupOptions = {}
): Promise<boolean> {
  return (await resolveCommandPathForRelay(command, options)) !== null
}

export async function resolveCommandPathForRelay(
  command: string,
  options: RelayCommandLookupOptions = {}
): Promise<string | null> {
  return (await resolveCommandPathAndEnvForRelay(command, options))?.paths[0] ?? null
}

async function resolveCommandPathAndEnvForRelay(
  command: string,
  options: RelayCommandLookupOptions = {}
): Promise<{ paths: string[]; env: Record<string, string> } | null> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  for (const spec of buildCommandLookupSpecs(command, platform, env, options.accountLoginShell)) {
    try {
      const { stdout } = await execFileAsync(spec.file, spec.args, {
        encoding: 'utf-8',
        env: buildRelayCommandEnv(env, platform),
        timeout: 5000,
        ...(spec.windowsHide ? { windowsHide: true } : {})
      })
      const resolvedPaths = getAbsoluteCommandPaths(stdout, platform)
      if (resolvedPaths.length > 0) {
        return { paths: resolvedPaths, env: parseRelayLoginEnv(stdout, AGENT_ENV_PREFIX) }
      }
    } catch {
      // Try the inherited-PATH fallback before reporting the agent missing.
    }
  }
  return null
}

export function hasAbsoluteCommandPath(output: string, platform: NodeJS.Platform): boolean {
  return getAbsoluteCommandPaths(output, platform).length > 0
}

function getAbsoluteCommandPaths(output: string, platform: NodeJS.Platform): string[] {
  const pathOps = platform === 'win32' ? win32 : path
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .map((line) => {
      const resolvedPath =
        platform === 'win32'
          ? line
          : line.startsWith(AGENT_PATH_PREFIX)
            ? line.slice(AGENT_PATH_PREFIX.length)
            : ''
      return pathOps.isAbsolute(resolvedPath) ? resolvedPath : null
    })
    .filter((resolvedPath): resolvedPath is string => resolvedPath !== null)
}

function buildPosixCommandLookupSpec(command: string, shell: string): CommandLookupSpec {
  const shellName = path.posix.basename(shell).toLowerCase()
  const script = buildRelayShCommandLookupScript(command, AGENT_PATH_PREFIX, AGENT_ENV_PREFIX)
  if (shellName === 'fish') {
    // Why: fish only supplies its login PATH; the POSIX walk owns the Windows-mount skip.
    return { file: shell, args: ['-ilc', `exec /bin/sh -c ${fishQuote(script)}`] }
  }
  return { file: shell, args: [getShellCommandMode(shell), script] }
}

function resolveAccountLoginShell(
  platform: NodeJS.Platform,
  accountLoginShell?: string | null
): string | null {
  if (accountLoginShell !== undefined) {
    return accountLoginShell
  }
  if (platform === 'win32') {
    return null
  }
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
