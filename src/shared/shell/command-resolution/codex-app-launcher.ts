import { access, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { CliFsReads } from './cli-fs-reads'
import {
  clearWindowsCodexAppDirCache,
  peekWindowsCodexAppBinDirectoriesCached,
  readWindowsCodexAppBinDirectoriesAsync,
  readWindowsCodexAppBinDirectoriesCached,
  type CodexAppDiscoveryOptions
} from './windows-codex-app-dirs'
import { createBoundedAsyncCache, joinPackageSubpath } from './windows-codex-msix-parsing'

export { provideWindowsCodexAppRegistryReader } from './windows-codex-app-dirs'

const MACOS_APPS = ['ChatGPT.app', 'Codex.app'] as const
const MACOS_SUBDIRS = ['Contents/Resources/codex-cli/bin', 'Contents/Resources'] as const
const DESKTOP_APP_BINARY_PATTERN =
  /(?:^|\/)(?:(?:ChatGPT|Codex)\.app\/Contents\/Resources\/(?:codex-cli\/bin\/)?codex|WindowsApps\/OpenAI\.(?:Codex|ChatGPT-Desktop)_[^/]+__2p2nqsd0c76g0\/app\/resources\/(?:codex-cli\/bin\/)?codex(?:\.exe)?)$/i

async function isRunnableBinary(
  platform: NodeJS.Platform,
  candidate: string,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  try {
    if (!(await stat(candidate)).isFile()) {
      return false
    }
    if (platform !== 'win32') {
      await access(candidate, constants.X_OK)
    }
    return true
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return false
  }
}

const foundBinCache = createBoundedAsyncCache<string | null>()

const foundBinCacheKey = (platform: NodeJS.Platform, homePath: string): string =>
  `${platform}\0${normalizePathDir(homePath, platform)}`

const binDirForExecutable = (platform: NodeJS.Platform, exePath: string | null): string | null =>
  exePath ? (platform === 'win32' ? win32 : posix).dirname(exePath) : null

export function resetCodexAppDiscoveryCachesForTests(): void {
  clearWindowsCodexAppDirCache()
  foundBinCache.clear()
}

const macosAppDirs = (homePath: string): string[] => {
  const roots = [posix.join(homePath, 'Applications'), '/Applications']
  return MACOS_SUBDIRS.flatMap((sub) =>
    roots.flatMap((root) => MACOS_APPS.map((app) => posix.join(root, app, sub)))
  )
}

export const isCodexDesktopAppBinaryPath = (command: string): boolean =>
  DESKTOP_APP_BINARY_PATTERN.test(command.replaceAll('\\', '/'))

export const normalizePathDir = (entry: string, platform: NodeJS.Platform): string => {
  const s = entry.trim()
  return platform === 'win32'
    ? win32
        .normalize(s.replace(/^"(.*)"$/, '$1').trim())
        .replace(/[\\/]+$/, '')
        .toLowerCase()
    : posix.normalize(s).replace(/\/+$/, '')
}

/** Preserve a desktop-app launcher that the user already added to PATH ahead of Orca's managed copy. */
export function isCodexAppFallback(
  command: string,
  pathEnv?: string | null,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!isCodexDesktopAppBinaryPath(command)) {
    return false
  }
  const win = platform === 'win32' || /^[A-Za-z]:[\\/]/.test(command) || command.startsWith('\\\\')
  const eff: NodeJS.Platform = win ? 'win32' : platform
  const dir = normalizePathDir((win ? win32 : posix).dirname(command), eff)
  return !(pathEnv ?? process.env.PATH ?? process.env.Path ?? '')
    .split(win ? ';' : posix.delimiter)
    .some((e) => e.trim() && normalizePathDir(e, eff) === dir)
}

export const peekCodexAppBinDirectoriesCached = (
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  env = process.env
): string[] | undefined =>
  platform === 'darwin'
    ? macosAppDirs(home)
    : platform === 'win32'
      ? peekWindowsCodexAppBinDirectoriesCached(home, env)
      : []

export const readCodexAppBinDirectoriesSync = (
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  env = process.env
): string[] =>
  platform === 'darwin'
    ? macosAppDirs(home)
    : platform === 'win32'
      ? readWindowsCodexAppBinDirectoriesCached(home, env)
      : []

export const readCodexAppBinDirectoriesAsync = async (
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  options: CodexAppDiscoveryOptions = {}
): Promise<string[]> =>
  platform === 'darwin'
    ? macosAppDirs(home)
    : platform === 'win32'
      ? readWindowsCodexAppBinDirectoriesAsync(home, options)
      : []

/** Bundled desktop-app Codex lookup, invoked only once PATH and standalone installs miss. */
export function* firstCodexAppFallback(
  commandName: string,
  platform: NodeJS.Platform,
  homePath: string,
  executableNames: string[],
  installDirAllowed?: (dir: string) => boolean
): CliFsReads<string | null> {
  if (commandName !== 'codex') {
    return null
  }
  const canUseCache = !installDirAllowed && (platform === 'darwin' || platform === 'win32')
  const cacheKey = canUseCache ? foundBinCacheKey(platform, homePath) : null
  if (cacheKey) {
    const cached = foundBinCache.peekFresh(cacheKey)
    if (cached !== undefined) {
      return cached
    }
  }
  const dirs = yield { kind: 'codex-app-dirs', platform, homePath }
  if (!Array.isArray(dirs)) {
    return null
  }
  for (const dir of installDirAllowed ? dirs.filter(installDirAllowed) : dirs) {
    for (const name of executableNames) {
      const candidate = joinPackageSubpath(dir, name)
      if ((yield { kind: 'runnable', platform, path: candidate }) === true) {
        if (cacheKey) {
          foundBinCache.remember(cacheKey, candidate)
        }
        return candidate
      }
    }
  }
  // Only macOS has a static complete dir list; Windows sync reads stale last-known dirs that must not poison rediscovery.
  if (cacheKey && platform === 'darwin') {
    foundBinCache.remember(cacheKey, null)
  }
  return null
}

/** In-memory cached desktop-app Codex bin directory (zero I/O); warmed off the spawn path. */
export function peekCachedCodexAppBinDirectory(
  platform: NodeJS.Platform = process.platform,
  homePath: string = homedir()
): string | null {
  if (platform !== 'darwin' && platform !== 'win32') {
    return null
  }
  const found = foundBinCache.peekLastKnown(foundBinCacheKey(platform, homePath))
  return binDirForExecutable(platform, found ?? null)
}

/** Fresh (within TTL) cached desktop-app Codex bin directory, or undefined on miss/expiry. */
export function peekFreshCodexAppBinDirectory(
  platform: NodeJS.Platform = process.platform,
  homePath: string = homedir()
): string | null | undefined {
  if (platform !== 'darwin' && platform !== 'win32') {
    return null
  }
  const found = foundBinCache.peekFresh(foundBinCacheKey(platform, homePath))
  return found === undefined ? undefined : binDirForExecutable(platform, found)
}

/** First runnable desktop-app Codex bin directory for child-PATH fallback, cached briefly across bursts. */
export async function findCodexAppBinDirectory(
  platform: NodeJS.Platform = process.platform,
  homePath: string = homedir(),
  options: CodexAppDiscoveryOptions = {}
): Promise<string | null> {
  if (platform !== 'darwin' && platform !== 'win32') {
    return null
  }
  options.signal?.throwIfAborted()
  const exe = platform === 'win32' ? 'codex.exe' : 'codex'
  const probe = async (signal?: AbortSignal): Promise<string | null> => {
    for (const dir of await readCodexAppBinDirectoriesAsync(platform, homePath, {
      ...options,
      signal
    })) {
      const candidate = joinPackageSubpath(dir, exe)
      if (await isRunnableBinary(platform, candidate, signal)) {
        return candidate
      }
    }
    return null
  }
  const useCache =
    !options.regQuery && options.registryReader === undefined && !options.env && !options.arch
  const found = useCache
    ? await foundBinCache.getOrLoad(
        foundBinCacheKey(platform, homePath),
        () => probe(),
        options.signal
      )
    : await probe(options.signal)
  return binDirForExecutable(platform, found)
}
