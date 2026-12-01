import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path'
import { firstWindowsPathEnvKey } from '../launch/cli-runtime-pairing-inputs'
import { getFnmDefaultAliasDirectories } from './fnm-default-alias-dirs'
import { getNvmVersionDirectories, nvmVersionDirectories } from './nvm-version-directories'
import { runCliFsReadsSync, type CliFsReads } from './cli-fs-reads'
import { getSystemCliInstallDirectories } from './system-cli-install-dirs'

export type ResolveCommandOptions = {
  pathEnv?: string | null
  platform?: NodeJS.Platform
  homePath?: string
  /** Skip the PATH scan; the caller already established absence there (agent detection batches it). */
  skipPathSearch?: boolean
  /** Reject fallback install directories the caller cannot run, e.g. a Windows mount in WSL. */
  installDirAllowed?: (dir: string) => boolean
  /** Cancel an async walk before admitting further filesystem reads. */
  signal?: AbortSignal
  /** Set false to bypass negative not-found caching and in-flight deduplication on async lookups. */
  cacheNotFound?: boolean
  /** Explicit cache scope for callers supplying a deterministic `installDirAllowed` filter. */
  notFoundCacheScope?: string
}

export function getExecutableNames(platform: NodeJS.Platform, commandName: string): string[] {
  if (platform === 'win32') {
    return [`${commandName}.cmd`, `${commandName}.exe`, `${commandName}.bat`, commandName]
  }

  return [commandName]
}

// Windows installers often quote PATH entries; cmd strips only double quotes, so match the terminal.
export const stripWindowsPathQuotes = (entry: string): string => entry.replace(/^"(.*)"$/, '$1')

/** Trims and unquotes a Windows PATH entry; POSIX entries are returned unchanged. */
export function normalizePathEntry(platform: NodeJS.Platform, entry: string): string {
  return platform === 'win32' ? stripWindowsPathQuotes(entry.trim()).trim() : entry
}

function splitPath(
  pathEnv: string | null | undefined,
  platform: NodeJS.Platform,
  pathDelimiter: string = delimiter
): string[] {
  if (!pathEnv) {
    return []
  }

  return pathEnv
    .split(pathDelimiter)
    .map((entry) => normalizePathEntry(platform, entry.trim()))
    .filter(Boolean)
}

/** Like execvp, relative and empty POSIX PATH entries search from the launch cwd; Windows skips
 *  empty entries. */
export function pathEnvRelativeTo(
  pathEnv: string | undefined,
  cwd: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (pathEnv === undefined) {
    return undefined
  }
  if (platform === 'win32') {
    return splitPath(pathEnv, platform, ';')
      .map((entry) => (win32.isAbsolute(entry) ? entry : win32.resolve(cwd, entry)))
      .join(';')
  }
  return pathEnv
    .split(':')
    .map((entry) => (posix.isAbsolute(entry) ? entry : posix.resolve(cwd, entry)))
    .join(':')
}

/** Whether a command line may name files relative to where it runs: a relative command, or any
 *  user-configured argument (no rule can tell `settings.json` or `--env-file=work env` from a
 *  word), so it may mean something else from another working directory. */
function invocationDependsOnCwd(command: string, userArgs: readonly string[]): boolean {
  return userArgs.length > 0 || (!isAbsolute(command) && /[\\/]/.test(command))
}

/** Where a catalog listing runs: `listIn`, unless the command line may mean something else
 *  outside the chat's `launchDirectory`. */
export function catalogListingDirectory(
  command: string,
  userArgs: readonly string[],
  listIn: string | undefined,
  launchDirectory: string | undefined
): string | undefined {
  return listIn &&
    launchDirectory &&
    launchDirectory !== listIn &&
    invocationDependsOnCwd(command, userArgs)
    ? launchDirectory
    : listIn
}

/** The environment for a child that runs elsewhere but must find what it would from `cwd`. */
export function envWithPathRelativeTo<T extends Record<string, string | undefined>>(
  env: T,
  cwd: string
): T {
  const key = env.PATH !== undefined ? 'PATH' : env.Path !== undefined ? 'Path' : null
  return key ? { ...env, [key]: pathEnvRelativeTo(env[key], cwd) } : env
}

function* firstRunnable(
  platform: NodeJS.Platform,
  directories: string[],
  executableNames: string[]
): CliFsReads<string | null> {
  for (const directory of directories) {
    for (const executableName of executableNames) {
      const path = join(directory, executableName)
      if ((yield { kind: 'runnable', platform, path }) === true) {
        return path
      }
    }
  }
  return null
}

function findFirstExecutable(
  platform: NodeJS.Platform,
  directories: string[],
  executableNames: string[]
): string | null {
  return runCliFsReadsSync(firstRunnable(platform, directories, executableNames))
}

function getBaseVersionManagerDirectories(platform: NodeJS.Platform, homePath: string): string[] {
  const directories = [
    join(homePath, '.volta', 'bin'),
    join(homePath, '.asdf', 'shims'),
    ...getFnmDefaultAliasDirectories(platform, homePath),
    join(homePath, '.local', 'share', 'mise', 'shims')
  ]

  if (platform === 'win32') {
    // Native Windows Claude installs here; GUI launches may lack the user PATH entry.
    directories.push(join(homePath, '.local', 'bin'))
    // Codex's official Windows installer; also absent from a GUI launch's PATH until restart.
    directories.push(join(homePath, 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'bin'))
    // Antigravity's official Windows installer; also absent from a GUI launch's PATH until restart.
    directories.push(join(homePath, 'AppData', 'Local', 'agy', 'bin'))
    // Qwen Code's standalone Windows installer places its qwen.cmd shim here.
    directories.push(join(homePath, 'AppData', 'Local', 'qwen-code', 'bin'))
    directories.push(join(homePath, 'AppData', 'Roaming', 'npm'))
    directories.push(join(homePath, 'AppData', 'Local', 'pnpm'))
    directories.push(join(homePath, 'AppData', 'Local', 'Yarn', 'bin'))
  } else {
    directories.push(join(homePath, '.local', 'bin'))
    // pnpm global bins vary by platform, unlike npm’s ~/.local/bin.
    if (platform === 'darwin') {
      directories.push(join(homePath, 'Library', 'pnpm'))
    } else {
      directories.push(join(homePath, '.local', 'share', 'pnpm'))
    }
    directories.push(join(homePath, '.yarn', 'bin'))
  }

  directories.push(join(homePath, '.bun', 'bin'))
  return directories
}

function getVersionManagerDirectories(
  platform: NodeJS.Platform,
  homePath: string,
  executableNames: string[]
): string[] {
  const directories = getBaseVersionManagerDirectories(platform, homePath)
  const firstNvmMatch = findFirstExecutable(
    platform,
    getNvmVersionDirectories(homePath),
    executableNames
  )
  if (firstNvmMatch) {
    directories.unshift(dirname(firstNvmMatch))
  }
  return directories
}

// Share native/WSL ordering: version-manager bins must precede system Homebrew/npm/snap installs.
function* cliInstallDirectories(platform: NodeJS.Platform, homePath: string): CliFsReads<string[]> {
  return [
    ...(yield* nvmVersionDirectories(homePath)),
    ...getBaseVersionManagerDirectories(platform, homePath),
    ...getSystemCliInstallDirectories(platform, homePath)
  ]
}

/** PATH entries first; install dirs are listed only once PATH misses. Returns null when absent. */
export function* cliCommandPathLookup(
  commandName: string,
  options: ResolveCommandOptions = {}
): CliFsReads<string | null> {
  const platform = options.platform ?? process.platform
  const names = getExecutableNames(platform, commandName)
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? null
  return (
    (yield* firstRunnable(platform, splitPath(pathEnv, platform), names)) ??
    (yield* firstRunnable(
      platform,
      (yield* cliInstallDirectories(platform, options.homePath ?? homedir())).filter(
        options.installDirAllowed ?? (() => true)
      ),
      names
    ))
  )
}

/** PATH entries first; install dirs are listed only once PATH misses. Run with cli-fs-reads. */
export function* cliCommandLookup(
  commandName: string,
  options: ResolveCommandOptions = {}
): CliFsReads<string> {
  return (yield* cliCommandPathLookup(commandName, options)) ?? commandName
}

export function resolveCliCommand(
  commandName: string,
  options: ResolveCommandOptions = {}
): string {
  return runCliFsReadsSync(cliCommandLookup(commandName, options))
}

/** A literal override, never falling back to an unverified command name. Run with cli-fs-reads. */
export function* executableCommandLookup(
  command: string,
  options: ResolveCommandOptions = {}
): CliFsReads<string | null> {
  const platform = options.platform ?? process.platform
  const expanded =
    command.startsWith('~/') || command.startsWith('~\\')
      ? join(options.homePath ?? homedir(), command.slice(2))
      : command
  if (isAbsolute(expanded)) {
    return (yield { kind: 'runnable', platform, path: expanded }) === true ? expanded : null
  }
  // Relative paths depend on the workspace, which a session-less catalog cannot name.
  if (expanded.includes('/') || expanded.includes('\\')) {
    return null
  }
  // The lookup returns an absolute path only after a runnable check.
  const resolved = yield* cliCommandLookup(expanded, options)
  return isAbsolute(resolved) ? resolved : null
}

export function resolveExecutableCommand(
  command: string,
  options: ResolveCommandOptions = {}
): string | null {
  return runCliFsReadsSync(executableCommandLookup(command, options))
}

/** Command-setting arguments get the `~/` a shell would expand. */
export function expandHomeArgs(args: readonly string[], homePath?: string): string[] {
  return args.map((token) =>
    token.startsWith('~/') ? resolve(homePath ?? homedir(), token.slice(2)) : token
  )
}

// Extensionless commands cannot spawn on Windows; .cmd/.bat use Orca's shim handling.
export function isSpawnableCommand(platform: NodeJS.Platform, command: string): boolean {
  return platform !== 'win32' || /\.(exe|com|cmd|bat)$/i.test(command)
}

/** `resolveCliCommands`' walk: each command's path, or its name when none is found. Run with
 *  cli-fs-reads. */
export function* cliCommandsLookup(
  commandNames: readonly string[],
  options: ResolveCommandOptions = {}
): CliFsReads<Map<string, string>> {
  const platform = options.platform ?? process.platform
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? null
  const pathDirectories = splitPath(pathEnv, platform)
  const homePath = options.homePath ?? homedir()
  const installDirectories = (yield* cliInstallDirectories(platform, homePath)).filter(
    options.installDirAllowed ?? (() => true)
  )
  const resolved = new Map<string, string>()

  for (const commandName of new Set(commandNames)) {
    const executableNames = getExecutableNames(platform, commandName)
    const pathCandidate = options.skipPathSearch
      ? null
      : yield* firstRunnable(platform, pathDirectories, executableNames)
    const installCandidate =
      pathCandidate ?? (yield* firstRunnable(platform, installDirectories, executableNames))
    resolved.set(commandName, installCandidate ?? commandName)
  }

  return resolved
}

export function resolveCliCommands(
  commandNames: readonly string[],
  options: ResolveCommandOptions = {}
): Map<string, string> {
  return runCliFsReadsSync(cliCommandsLookup(commandNames, options))
}

export function resolveCodexCommand(options: ResolveCommandOptions = {}): string {
  return resolveCliCommand('codex', options)
}

export function resolveClaudeCommand(options: ResolveCommandOptions = {}): string {
  return resolveCliCommand('claude', options)
}

/** Pair resolved script CLIs with sibling Node on PATH to preserve their installed native-module ABI (#10932).
 * Fallback discovery can find a v20 CLI while PATH leads with v22; env-node shebangs would crash on require.
 * Prepend only if sibling Node exists and the CLI is not a compiled binary. */
export function withCliRuntimeOnPath<T extends NodeJS.ProcessEnv>(
  commandPath: string,
  env: T,
  options: Pick<ResolveCommandOptions, 'platform'> = {}
): T {
  return runCliFsReadsSync(cliRuntimePathPairing(commandPath, env, options))
}

/** withCliRuntimeOnPath's walk; run with cli-fs-reads. */
export function* cliRuntimePathPairing<T extends NodeJS.ProcessEnv>(
  commandPath: string,
  env: T,
  options: Pick<ResolveCommandOptions, 'platform'> = {}
): CliFsReads<T> {
  const platform = options.platform ?? process.platform
  if (!isAbsolute(commandPath)) {
    return env
  }
  const commandDirectory = dirname(commandPath)
  if (
    !(yield* firstRunnable(platform, [commandDirectory], getExecutableNames(platform, 'node'))) ||
    (yield { kind: 'native', path: commandPath }) === true
  ) {
    return env
  }
  const pathKey = platform === 'win32' ? firstWindowsPathEnvKey(env) : 'PATH'
  const pathDelimiter = platform === 'win32' ? ';' : delimiter
  // Missing child PATH inherits Orca’s; pair over that inherited value.
  const segments = splitPath(env[pathKey] ?? process.env[pathKey], platform, pathDelimiter)
  const alternateCasePathKeys =
    platform === 'win32'
      ? Object.keys(env).filter(
          (name) => name !== pathKey && name.toLowerCase() === pathKey.toLowerCase()
        )
      : []
  if (segments[0] === commandDirectory && alternateCasePathKeys.length === 0) {
    return env
  }
  const next = [commandDirectory, ...segments.filter((entry) => entry !== commandDirectory)].join(
    pathDelimiter
  )
  const paired = { ...env, [pathKey]: next }
  // Windows environment keys ignore case but object spreads do not; remove alternate-case twins that could shadow the new PATH.
  for (const name of alternateCasePathKeys) {
    delete paired[name]
  }
  return paired as T
}

// Why: Node-script CLIs need their version-manager sibling `node` on PATH.
export function getVersionManagerBinPaths(options: ResolveCommandOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const homePath = options.homePath ?? homedir()
  const nodeNames = getExecutableNames(platform, 'node')
  return getVersionManagerDirectories(platform, homePath, nodeNames)
}
