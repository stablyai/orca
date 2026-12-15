import { readdir, readlink, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import {
  createBoundedAsyncCache,
  isLocalWindowsDrivePath,
  joinPackageSubpath,
  parseWindowsAppModelFamilySubkeys,
  parseWindowsPackageRootFolder,
  sortWindowsCodexPackageFullNames,
  WINDOWS_CODEX_FAMILY_DIR_PATTERN,
  WINDOWS_CODEX_PACKAGE_DIR_PATTERN,
  WINDOWS_CODEX_PACKAGE_FAMILIES,
  windowsCodexAppBinDirectoriesFromInstallLocations
} from './windows-codex-msix-parsing'

const APPMODEL_ROOT =
  'Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository'
const REG_QUERY_TIMEOUT_MS = 2_000

export type WindowsCodexAppRegistryReader = {
  readHkcuKey: (
    subkey: string
  ) => Record<string, { value?: unknown } | undefined> | null | undefined
  decodeRegExeOutput?: (bytes: Buffer) => Promise<string>
}
export type WindowsRegQueryFn = (args: string[]) => Promise<{ code: number | null; stdout: string }>
export type CodexAppDiscoveryOptions = {
  env?: NodeJS.ProcessEnv
  arch?: string
  signal?: AbortSignal
  regQuery?: WindowsRegQueryFn
  registryReader?: WindowsCodexAppRegistryReader | null
}

let registeredReader: WindowsCodexAppRegistryReader | null = null
export function provideWindowsCodexAppRegistryReader(
  reader: WindowsCodexAppRegistryReader | null
): void {
  registeredReader = reader
}

const hasWindowsCodexExe = (dir: string): Promise<boolean> =>
  stat(joinPackageSubpath(dir, 'codex.exe')).then(
    (info) => info.isFile(),
    () => false
  )

async function filterRunnableDirs(dirs: readonly string[]): Promise<string[]> {
  const flags = await Promise.all(dirs.map(hasWindowsCodexExe))
  return dirs.filter((_, index) => flags[index])
}

const windowsDirCache = createBoundedAsyncCache<string[]>()
export const clearWindowsCodexAppDirCache = (): void => windowsDirCache.clear()

function lookupContext(homePath: string, env: NodeJS.ProcessEnv) {
  const readEnv = (names: readonly string[]) => names.map((n) => env[n]?.trim()).find(Boolean)
  const localAppData =
    readEnv(['LOCALAPPDATA', 'LocalAppData']) ?? joinPackageSubpath(homePath, 'AppData', 'Local')
  const raw = [
    readEnv(['ProgramW6432', 'PROGRAMW6432']),
    readEnv(['ProgramFiles', 'PROGRAMFILES'])
  ].filter((r): r is string => Boolean(r))
  const programFilesRoots = [
    ...new Map((raw.length ? raw : ['C:\\Program Files']).map((r) => [r.toLowerCase(), r])).values()
  ]
  const key = JSON.stringify(
    [homePath, localAppData, ...programFilesRoots].map((s) => s.toLowerCase())
  )
  return { key, localAppData, programFilesRoots }
}

const listMatchingDirs = (root: string, pattern: RegExp) =>
  readdir(root, { withFileTypes: true }).then(
    (list) => list.filter((e) => e.isDirectory() && pattern.test(e.name)).map((e) => e.name),
    () => []
  )

async function discoverFromAliases(
  localAppData: string
): Promise<{ locations: string[]; resolvedFamilies: Set<string> }> {
  const base = joinPackageSubpath(localAppData, 'Microsoft', 'WindowsApps')
  const locations: string[] = []
  const resolvedFamilies = new Set<string>()
  for (const family of await listMatchingDirs(base, WINDOWS_CODEX_FAMILY_DIR_PATTERN)) {
    const dir = joinPackageSubpath(base, family)
    for (const entry of await readdir(dir).catch(() => [])) {
      if (!entry.toLowerCase().endsWith('.exe')) {
        continue
      }
      const link = await readlink(joinPackageSubpath(dir, entry)).catch(() => null)
      if (!link) {
        continue
      }
      const target = (
        process.platform === 'win32' || isLocalWindowsDrivePath(link) ? win32 : posix
      ).resolve(dir, link)
      const match =
        (process.platform !== 'win32' || isLocalWindowsDrivePath(target)) &&
        /^(.*[\\/]WindowsApps[\\/]([^\\/]+))(?:[\\/]|$)/i.exec(target)
      if (match && WINDOWS_CODEX_PACKAGE_DIR_PATTERN.test(match[2])) {
        locations.push(match[1])
        resolvedFamilies.add(family.toLowerCase())
      }
    }
  }
  return { locations, resolvedFamilies }
}

const REG_MISS = { code: null, stdout: '' }

async function resolveRootFolder(
  fullName: string,
  programFilesRoots: readonly string[],
  reader: WindowsCodexAppRegistryReader | null,
  regQuery: WindowsRegQueryFn
): Promise<string[]> {
  const pkgSubkey = `${APPMODEL_ROOT}\\Packages\\${fullName}`
  const matchesPackage = (candidate: string | null): candidate is string =>
    Boolean(candidate && win32.basename(candidate).toLowerCase() === fullName.toLowerCase())
  try {
    const val = reader?.readHkcuKey(pkgSubkey)?.PackageRootFolder?.value
    const trimmed = typeof val === 'string' ? val.trim().replace(/[\\/]+$/, '') : ''
    if (isLocalWindowsDrivePath(trimmed) && matchesPackage(trimmed)) {
      return [trimmed]
    }
  } catch {
    // Fall back to reg.exe below.
  }
  const q = await regQuery(['query', `HKCU\\${pkgSubkey}`, '/v', 'PackageRootFolder']).catch(
    () => REG_MISS
  )
  const root = q.code === 0 ? parseWindowsPackageRootFolder(q.stdout) : null
  return matchesPackage(root)
    ? [root]
    : programFilesRoots.map((pf) => joinPackageSubpath(pf, 'WindowsApps', fullName))
}

async function discoverFromRegistry(
  programFilesRoots: readonly string[],
  hostArch: string,
  reader: WindowsCodexAppRegistryReader | null,
  regQuery: WindowsRegQueryFn,
  skipFamilies: ReadonlySet<string>
): Promise<string[]> {
  const families = WINDOWS_CODEX_PACKAGE_FAMILIES.filter(
    (family) => !skipFamilies.has(family.toLowerCase())
  )
  const perFamily = await Promise.all(
    families.map(async (family) => {
      const familySubkey = `${APPMODEL_ROOT}\\Families\\${family}`
      try {
        if (reader && reader.readHkcuKey(familySubkey) == null) {
          return []
        }
      } catch {
        // Unreadable/missing addon falls back to reg.exe.
      }
      const res = await regQuery(['query', `HKCU\\${familySubkey}`]).catch(() => REG_MISS)
      if (res.code !== 0) {
        return []
      }
      const names = sortWindowsCodexPackageFullNames(
        parseWindowsAppModelFamilySubkeys(res.stdout, family),
        hostArch
      )
      return (
        await Promise.all(
          names.map((n) => resolveRootFolder(n, programFilesRoots, reader, regQuery))
        )
      ).flat()
    })
  )
  return perFamily.flat()
}

const defaultRegQuery =
  (reader: WindowsCodexAppRegistryReader | null): WindowsRegQueryFn =>
  async (args) => {
    if (process.platform !== 'win32') {
      return { code: 1, stdout: '' }
    }
    const res = await runProcess({
      program: windowsSystem32Binary('reg.exe'),
      args,
      timeoutMs: REG_QUERY_TIMEOUT_MS,
      captureStdoutAsBytes: true
    })
    const bytes = res.stdoutBytes ?? Buffer.alloc(0)
    const stdout = reader?.decodeRegExeOutput
      ? await reader.decodeRegExeOutput(bytes)
      : bytes.toString('utf8')
    return { code: res.timedOut ? null : res.code, stdout }
  }

export async function readWindowsCodexAppBinDirectoriesAsync(
  homePath: string = homedir(),
  options: CodexAppDiscoveryOptions = {}
): Promise<string[]> {
  options.signal?.throwIfAborted()
  const { key, localAppData, programFilesRoots } = lookupContext(
    homePath,
    options.env ?? process.env
  )
  const hostArch = options.arch ?? process.arch
  const reader = options.registryReader !== undefined ? options.registryReader : registeredReader
  const useCache =
    !options.regQuery && options.registryReader === undefined && !options.env && !options.arch
  const load = async () => {
    const { locations: aliasLocs, resolvedFamilies } = await discoverFromAliases(localAppData)
    // Short-circuit when an alias already holds codex.exe; otherwise skip registry for resolved families.
    const verifiedAlias = await filterRunnableDirs(
      windowsCodexAppBinDirectoriesFromInstallLocations(aliasLocs)
    )
    if (verifiedAlias.length > 0) {
      return verifiedAlias
    }
    const regLocs = await discoverFromRegistry(
      programFilesRoots,
      hostArch,
      reader,
      options.regQuery ?? defaultRegQuery(reader),
      resolvedFamilies
    )
    const candidates = windowsCodexAppBinDirectoriesFromInstallLocations([...aliasLocs, ...regLocs])
    return useCache ? filterRunnableDirs(candidates) : candidates
  }
  return useCache ? [...(await windowsDirCache.getOrLoad(key, load, options.signal))] : load()
}

export const peekWindowsCodexAppBinDirectoriesCached = (
  homePath: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string[] | undefined => {
  const cached = windowsDirCache.peekLastKnown(lookupContext(homePath, env).key)
  return cached ? [...cached] : undefined
}

export const readWindowsCodexAppBinDirectoriesCached = (
  homePath: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string[] => peekWindowsCodexAppBinDirectoriesCached(homePath, env) ?? []
