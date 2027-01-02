import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, toNamespacedPath } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as WindowsSecurityModule from '@orca/windows-security'
import { ORCAD_WINDOWS_SECURITY_FILENAME } from '../remote-runtime/orcad-distribution/orcad-artifacts'
import { isBunCompiledExecutable } from '../runtime/bun-compiled-executable'
import { installSiblingDir } from '../runtime/install-sibling-require'
import { errorMessage } from '../errors/error-message'

export type WindowsSecurityAddon = typeof WindowsSecurityModule
/** Raw staged `.node` binaries omit `index.js`'s `hasNativeExport` wrapper, and stale builds may lack newer exports. */
export type RawWindowsSecurityBinding = Omit<
  WindowsSecurityAddon,
  | 'hasNativeExport'
  | 'compareAndWriteGenericCredential'
  | 'readGenericCredentialAsync'
  | 'deleteGenericCredentialAsync'
  | 'driveConnectionsAsync'
  | 'processResourcesAsync'
  | 'dpapiUnprotectData'
  | 'dpapiProtectData'
> &
  Partial<
    Pick<
      WindowsSecurityAddon,
      | 'hasNativeExport'
      | 'compareAndWriteGenericCredential'
      | 'readGenericCredentialAsync'
      | 'deleteGenericCredentialAsync'
      | 'driveConnectionsAsync'
      | 'processResourcesAsync'
      | 'dpapiUnprotectData'
      | 'dpapiProtectData'
    >
  >

/** The addon (every path namespaced, async writes ordered per path) and the token's user SID. */
export type WindowsSecurity = {
  addon: Omit<WindowsSecurityAddon, 'currentUserSid'>
  userSid: string
  modulePath?: string
}

/** FILE_ALL_ACCESS, what SDDL prints as `FA`. */
export const WINDOWS_FILE_ALL_ACCESS = 0x1f01ff
/** FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, what icacls calls `(RX)`. */
export const WINDOWS_FILE_READ_EXECUTE = 0x1200a9

const compiledExecutable = isBunCompiledExecutable()
const nativeLookupDirectory = compiledExecutable
  ? installSiblingDir(dirname(process.execPath))
  : basename(__dirname) === 'secure-storage' &&
      (basename(__filename) === 'windows-security-addon.ts' ||
        basename(__filename) === 'windows-security-addon.js')
    ? join(__dirname, '..')
    : __dirname
let cachedRequireFromHere: NodeRequire | undefined

function getRequireFromHere(): NodeRequire {
  cachedRequireFromHere ??= createRequire(
    compiledExecutable
      ? join(nativeLookupDirectory, 'package.json')
      : nativeLookupDirectory === __dirname
        ? __filename
        : new URL(`../${basename(__filename)}`, pathToFileURL(__filename))
  )
  return cachedRequireFromHere
}

let loaded: WindowsSecurity | { error: string } | null = null

/** Load orcad’s staged binary at its slot root; desktop/CLI packages must resolve inside the app.
 * Bare package lookup could escape to C:\node_modules, which another local user can create. */
export function loadWindowsSecurity(): WindowsSecurity | { error: string } {
  loaded ??= loadOnce()
  return loaded
}

let loading: Promise<WindowsSecurity | { error: string }> | undefined

export async function loadWindowsSecurityAsync(): Promise<WindowsSecurity | { error: string }> {
  if (loaded) {
    return loaded
  }
  loading ??= loadOnceAsync()
  try {
    const result = await loading
    loaded ??= result
    return loaded
  } finally {
    loading = undefined
  }
}

async function loadOnceAsync(): Promise<WindowsSecurity | { error: string }> {
  if (process.platform !== 'win32') {
    return { error: `unsupported on ${process.platform}` }
  }
  const req = getRequireFromHere()
  const failures: string[] = []
  const candidates = [
    () => join(nativeLookupDirectory, ORCAD_WINDOWS_SECURITY_FILENAME),
    ...(compiledExecutable
      ? []
      : [() => join(nativeLookupDirectory, '..', '..', ORCAD_WINDOWS_SECURITY_FILENAME)]),
    () => trustedPackagePathAsync(req.resolve('@orca/windows-security'), appRoots())
  ]
  for (const candidate of candidates) {
    try {
      const modulePath = await candidate()
      return { ...prepare(req(modulePath)), modulePath }
    } catch (error) {
      failures.push(errorMessage(error))
    }
  }
  return { error: failures.join('; ') }
}

export async function trustedPackagePathAsync(
  resolved: string,
  roots: readonly string[]
): Promise<string> {
  const real = await realpath(resolved)
  for (const root of roots) {
    if (isInsidePackageRoot(real, await realpath(root))) {
      return real
    }
  }
  throw new Error(`refusing @orca/windows-security outside the app: ${real}`)
}

function loadOnce(): WindowsSecurity | { error: string } {
  if (process.platform !== 'win32') {
    return { error: `unsupported on ${process.platform}` }
  }
  const req = getRequireFromHere()
  const failures: string[] = []
  const candidates = [
    () => join(nativeLookupDirectory, ORCAD_WINDOWS_SECURITY_FILENAME),
    ...(compiledExecutable
      ? []
      : [() => join(nativeLookupDirectory, '..', '..', ORCAD_WINDOWS_SECURITY_FILENAME)]),
    () => trustedPackagePath(req.resolve('@orca/windows-security'), appRoots())
  ]
  for (const candidate of candidates) {
    try {
      // Reading the SID is also what makes the package load its deferred .node binary.
      const modulePath = candidate()
      return { ...prepare(req(modulePath)), modulePath }
    } catch (error) {
      failures.push(errorMessage(error))
    }
  }
  return { error: failures.join('; ') }
}

/** Packaged resources or checkout root; electron-vite chunks sit one level deeper in out/main/chunks. */
function appRoots(): string[] {
  if (compiledExecutable) {
    return [nativeLookupDirectory]
  }
  const checkout =
    basename(nativeLookupDirectory) === 'chunks'
      ? join(nativeLookupDirectory, '..', '..', '..')
      : join(nativeLookupDirectory, '..', '..')
  // Electron only, so not on Node's Process type; the CLI runs under Electron as Node too.
  return 'resourcesPath' in process && typeof process.resourcesPath === 'string'
    ? [process.resourcesPath, checkout]
    : [checkout]
}

/** `resolved` when its real location is inside one of `roots`; throws otherwise. */
export function trustedPackagePath(resolved: string, roots: readonly string[]): string {
  const real = realpathSync(resolved)
  if (roots.some((root) => isInsidePackageRoot(real, realpathSync(root)))) {
    return real
  }
  throw new Error(`refusing @orca/windows-security outside the app: ${real}`)
}

function isInsidePackageRoot(real: string, root: string): boolean {
  const fromRoot = relative(root, real)
  return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot)
}

/** Namespace paths once for MAX_PATH-limited Win32 APIs. Serialize async writes per path so a read/merge grant cannot race a re-lock and restore broader access.
 * Sync grants finish on main before restrictAsync’s post-apply verification; a broader result fails verification and evicts the directory for bounded retry. */
function prepare(raw: RawWindowsSecurityBinding): WindowsSecurity {
  const writes = new Map<string, Promise<unknown>>()
  const inPathOrder = (path: string, write: (namespaced: string) => Promise<void>) => {
    const namespaced = toNamespacedPath(path)
    const key = namespaced.toLowerCase()
    const run = () => write(namespaced)
    const next = (writes.get(key) ?? Promise.resolve()).then(run, run)
    const settled = next.catch(() => undefined)
    writes.set(key, settled)
    void settled.then(() => {
      if (writes.get(key) === settled) {
        writes.delete(key)
      }
    })
    return next
  }
  return {
    userSid: raw.currentUserSid(),
    addon: {
      getDaclAces: (path) => raw.getDaclAces(toNamespacedPath(path)),
      setDaclSddl: (path, sddl) => raw.setDaclSddl(toNamespacedPath(path), sddl),
      setDaclSddlAsync: (path, sddl) =>
        inPathOrder(path, (namespaced) => raw.setDaclSddlAsync(namespaced, sddl)),
      createFileWithDacl: (path, sddl, data, strict) =>
        raw.createFileWithDacl(toNamespacedPath(path), sddl, data, strict),
      readFileWithDacl: (path, maxBytes) => raw.readFileWithDacl(toNamespacedPath(path), maxBytes),
      readGenericCredential: (target) => raw.readGenericCredential(target),
      readGenericCredentialAsync: async (target) =>
        typeof raw.readGenericCredentialAsync === 'function' &&
        raw.hasNativeExport?.('readGenericCredentialAsync') !== false
          ? raw.readGenericCredentialAsync(target)
          : raw.readGenericCredential(target),
      deleteGenericCredentialAsync: async (target) => {
        if (typeof raw.deleteGenericCredentialAsync !== 'function') {
          throw new Error('deleteGenericCredentialAsync is unavailable in windows-security')
        }
        return raw.deleteGenericCredentialAsync(target)
      },
      writeGenericCredential: (target, user, data) =>
        raw.writeGenericCredential(target, user, data),
      compareAndWriteGenericCredential: (target, user, data, expected) => {
        if (typeof raw.compareAndWriteGenericCredential !== 'function') {
          throw new Error('compareAndWriteGenericCredential is unavailable in windows-security')
        }
        return raw.compareAndWriteGenericCredential(target, user, data, expected)
      },
      grantAccess: (path, sid, mask, options) =>
        raw.grantAccess(toNamespacedPath(path), sid, mask, options),
      grantAccessAsync: (path, sid, mask, options) =>
        inPathOrder(path, (namespaced) => raw.grantAccessAsync(namespaced, sid, mask, options)),
      clearStdHandleInheritance: () => raw.clearStdHandleInheritance(),
      spawnDetachedIsolated: (file, commandLine, cwd, environmentBlock, onExit) =>
        raw.spawnDetachedIsolated(file, commandLine, cwd, environmentBlock, onExit),
      spawnDetachedAppIsolated: (file, commandLine, cwd, environmentBlock, onExit) =>
        raw.spawnDetachedAppIsolated(file, commandLine, cwd, environmentBlock, onExit),
      isolatedSpawnBreaksAwayFromJob: () => raw.isolatedSpawnBreaksAwayFromJob(),
      tcpClientOwnerAsync: (clientHost, clientPort, serverHost, serverPort) =>
        raw.tcpClientOwnerAsync(clientHost, clientPort, serverHost, serverPort),
      driveConnectionsAsync: async (letters) => {
        if (typeof raw.driveConnectionsAsync !== 'function') {
          throw new Error('driveConnectionsAsync is unavailable in windows-security')
        }
        return raw.driveConnectionsAsync(letters)
      },
      processResourcesAsync: async () => {
        if (typeof raw.processResourcesAsync !== 'function') {
          throw new Error('processResourcesAsync is unavailable in windows-security')
        }
        return raw.processResourcesAsync()
      },
      // hasNativeExport catches a stale PACKAGE binary too: index.js always defines the forwarder,
      // so a plain typeof check would pass and the native call would throw a bare TypeError instead.
      dpapiUnprotectData: (blob) => {
        if (
          typeof raw.dpapiUnprotectData !== 'function' ||
          raw.hasNativeExport?.('dpapiUnprotectData') === false
        ) {
          throw new Error(
            'dpapiUnprotectData is unavailable in windows-security; rebuild the addon'
          )
        }
        return raw.dpapiUnprotectData(blob)
      },
      dpapiProtectData: (data) => {
        if (
          typeof raw.dpapiProtectData !== 'function' ||
          raw.hasNativeExport?.('dpapiProtectData') === false
        ) {
          throw new Error('dpapiProtectData is unavailable in windows-security; rebuild the addon')
        }
        return raw.dpapiProtectData(data)
      },
      // Staged orcad binaries are loaded directly (.node) without index.js's hasNativeExport wrapper.
      hasNativeExport: (name) =>
        typeof raw.hasNativeExport === 'function'
          ? raw.hasNativeExport(name)
          : typeof Object.getOwnPropertyDescriptor(raw, name)?.value === 'function'
    }
  }
}

/** Wrap fake addons identically to production; null simulates a load failure with `loadError`. */
export function setWindowsSecurityForTests(
  addon: RawWindowsSecurityBinding | null,
  loadError = 'disabled for tests'
): void {
  loaded = addon ? prepare(addon) : { error: loadError }
}

export function resetWindowsSecurityLoadForTests(): void {
  loaded = null
}
