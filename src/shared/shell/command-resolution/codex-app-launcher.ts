import { access, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { CliFsReads } from './cli-fs-reads'
import {
  clearWindowsCodexAppDirCache,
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

const foundBinDirCache = createBoundedAsyncCache<{ platform: NodeJS.Platform; dir: string | null }>(
  ({ platform, dir }) =>
    dir === null ||
    isRunnableBinary(
      platform,
      joinPackageSubpath(dir, platform === 'win32' ? 'codex.exe' : 'codex')
    )
)

export function resetCodexAppDiscoveryCachesForTests(): void {
  clearWindowsCodexAppDirCache()
  foundBinDirCache.clear()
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
  const dirs = commandName === 'codex' ? yield { kind: 'codex-app-dirs', platform, homePath } : null
  if (!Array.isArray(dirs)) {
    return null
  }
  for (const dir of installDirAllowed ? dirs.filter(installDirAllowed) : dirs) {
    for (const name of executableNames) {
      const candidate = joinPackageSubpath(dir, name)
      if ((yield { kind: 'runnable', platform, path: candidate }) === true) {
        return candidate
      }
    }
  }
  return null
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
  const probe = async (
    signal?: AbortSignal
  ): Promise<{ platform: NodeJS.Platform; dir: string | null }> => {
    for (const dir of await readCodexAppBinDirectoriesAsync(platform, homePath, {
      ...options,
      signal
    })) {
      if (await isRunnableBinary(platform, joinPackageSubpath(dir, exe), signal)) {
        return { platform, dir }
      }
    }
    return { platform, dir: null }
  }
  const useCache =
    !options.regQuery && options.registryReader === undefined && !options.env && !options.arch
  return useCache
    ? (
        await foundBinDirCache.getOrLoad(
          `${platform}\0${homePath}`,
          () => probe(),
          options.signal,
          options.now
        )
      ).dir
    : (await probe(options.signal)).dir
}
