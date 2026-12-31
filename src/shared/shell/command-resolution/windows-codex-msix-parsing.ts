import { join, win32 } from 'node:path'
import { PromiseSettlementWaiters } from '../../concurrency/promise-settlement-waiters'

export const WINDOWS_CODEX_PACKAGE_FAMILIES = [
  'OpenAI.Codex_2p2nqsd0c76g0',
  'OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0'
] as const
export const WINDOWS_CODEX_FAMILY_DIR_PATTERN = /^OpenAI\.(?:Codex|ChatGPT-Desktop)_2p2nqsd0c76g0$/i
export const WINDOWS_CODEX_PACKAGE_DIR_PATTERN =
  /^OpenAI\.(?:Codex|ChatGPT-Desktop)_(\d+(?:\.\d+){1,3})_([A-Za-z0-9-]+)__2p2nqsd0c76g0$/i
const WINDOWS_PACKAGE_ROOT_LINE = /^\s*PackageRootFolder\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im
const WINDOWS_DRIVE_PATH_PATTERN = /^[A-Za-z]:[\\/]/
const CACHE_TTL_MS = 30_000
const CACHE_LIMIT = 8

export const isLocalWindowsDrivePath = (value: string): boolean =>
  WINDOWS_DRIVE_PATH_PATTERN.test(value) && !value.startsWith('\\\\')

export const joinPackageSubpath = (root: string, ...segments: string[]): string =>
  process.platform === 'win32' || WINDOWS_DRIVE_PATH_PATTERN.test(root) || root.startsWith('\\\\')
    ? win32.join(root, ...segments)
    : join(root, ...segments)

export function createBoundedAsyncCache<T>() {
  const entries = new Map<string, { at: number; value: T }>()
  const inFlight = new Map<string, PromiseSettlementWaiters<T>>()
  const writeEntry = (key: string, value: T, at: number): void => {
    if (!entries.has(key) && entries.size >= CACHE_LIMIT) {
      entries.delete(entries.keys().next().value!)
    }
    entries.set(key, { at, value })
  }
  return {
    peekLastKnown: (key: string): T | undefined => entries.get(key)?.value,
    peekFresh: (key: string): T | undefined => {
      const hit = entries.get(key)
      return hit && Date.now() - hit.at < CACHE_TTL_MS ? hit.value : undefined
    },
    remember: (key: string, value: T): void => {
      writeEntry(key, value, Date.now())
    },
    async getOrLoad(key: string, load: () => Promise<T>, signal?: AbortSignal) {
      const abort = () =>
        signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
      if (signal?.aborted) {
        throw abort()
      }
      const hit = entries.get(key)
      if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
        return hit.value
      }
      let waiters = inFlight.get(key)
      if (!waiters) {
        const created = new PromiseSettlementWaiters(
          load()
            .then((value) => {
              if (inFlight.get(key) === created) {
                writeEntry(key, value, Date.now())
              }
              return value
            })
            .finally(() => {
              if (inFlight.get(key) === created) {
                inFlight.delete(key)
              }
            })
        )
        waiters = created
        inFlight.set(key, created)
      }
      return waiters.wait({ signal, createAbortError: abort })
    },
    clear: (): void => {
      entries.clear()
      inFlight.clear()
    }
  }
}

/** Sort MSIX package full names newest version first, breaking ties by matching architecture. */
export function sortWindowsCodexPackageFullNames(
  names: readonly string[],
  hostArch: string = process.arch
): string[] {
  const rank = (pkg: string) =>
    pkg.toLowerCase() === hostArch.toLowerCase() ? 2 : pkg.toLowerCase() === 'neutral' ? 1 : 0
  return [...new Set(names)]
    .flatMap((name) => {
      const m = WINDOWS_CODEX_PACKAGE_DIR_PATTERN.exec(name)
      return m
        ? [{ name, ver: m[1].split('.').map((p) => Number.parseInt(p, 10) || 0), arch: m[2] }]
        : []
    })
    .sort((a, b) => {
      for (let i = 0; i < Math.max(a.ver.length, b.ver.length); i += 1) {
        const diff = (b.ver[i] ?? 0) - (a.ver[i] ?? 0)
        if (diff !== 0) {
          return diff
        }
      }
      return rank(b.arch) - rank(a.arch) || b.name.localeCompare(a.name)
    })
    .map((e) => e.name)
}

export function parseWindowsAppModelFamilySubkeys(output: string, family: string): string[] {
  const suffix = `\\${family}\\`.toLowerCase()
  return output.split(/\r?\n/).flatMap((raw) => {
    const line = raw.trim()
    const idx = /^HKEY_/i.test(line) ? line.toLowerCase().lastIndexOf(suffix) : -1
    const name = idx === -1 ? '' : line.slice(idx + suffix.length)
    return name && !name.includes('\\') && WINDOWS_CODEX_PACKAGE_DIR_PATTERN.test(name)
      ? [name]
      : []
  })
}

export function parseWindowsPackageRootFolder(output: string): string | null {
  const raw = WINDOWS_PACKAGE_ROOT_LINE.exec(output)?.[1]
    ?.trim()
    .replace(/^"(.*)"$/, '$1')
    .trim()
  return raw && !/[\0\r\n]/.test(raw) && isLocalWindowsDrivePath(raw)
    ? raw.replace(/[\\/]+$/, '')
    : null
}

export function windowsCodexAppBinDirectoriesFromInstallLocations(
  locations: readonly string[]
): string[] {
  const seen = new Set<string>()
  return locations.flatMap((location) => {
    const root = location.trim().replace(/[\\/]+$/, '')
    if (!root) {
      return []
    }
    return [
      joinPackageSubpath(root, 'app', 'resources'),
      joinPackageSubpath(root, 'app', 'resources', 'codex-cli', 'bin')
    ].filter((dir) => {
      const key = dir.toLowerCase()
      return seen.has(key) ? false : (seen.add(key), true)
    })
  })
}
