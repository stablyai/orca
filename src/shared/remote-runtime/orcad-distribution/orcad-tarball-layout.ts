import { randomUUID } from 'node:crypto'
import {
  access,
  chmod,
  constants,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isValidAppVersion } from '../../app-lifecycle/identity/app-version'
import { ORCAD_LOCAL_SERVE_SELECTION_ENTRY } from '../serve-supervisor/orcad-local-serve-selection'
import { ORCAD_CLI_ENTRY_FILENAME, ORCAD_SERVER_ENTRY_FILENAME } from './orcad-artifacts'

export const ORCAD_TARBALL_RELEASES_DIR = 'releases'
export const ORCAD_TARBALL_CURRENT_LINK = 'current'
export const ORCAD_TARBALL_LAUNCHER_REL = 'bin/orca-ide'
export const ORCAD_TARBALL_SHA256SUMS_FILENAME = 'orca-server-sha256sums.txt'

const SAFE_RELEASE_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u

export type OrcadTarballArch = 'x64' | 'arm64'

export type OrcadTarballInstall = {
  layout: 'flat' | 'versioned'
  installRoot: string
  releaseRoot: string
  version: string
  target: string
  arch: OrcadTarballArch
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export function isSafeOrcadReleaseVersion(version: string): boolean {
  return SAFE_RELEASE_VERSION_RE.test(version) && isValidAppVersion(version)
}

export function orcadTarballAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  if (platform !== 'linux' || (arch !== 'x64' && arch !== 'arm64')) {
    return null
  }
  return `orca-server-linux-${arch}.tar.gz`
}

export function parseOrcadTarballVersionFile(
  content: string
): { version: string; target: string; arch: OrcadTarballArch } | null {
  let version: string | null = null
  let target: string | null = null
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line.startsWith('orca ')) {
      version = line.slice('orca '.length).trim()
    } else if (line.startsWith('target ')) {
      target = line.slice('target '.length).trim()
    }
  }
  if (!version || !target || !isSafeOrcadReleaseVersion(version)) {
    return null
  }
  const match = /^linux-(x64|arm64)-glibc$/u.exec(target)
  const arch: OrcadTarballArch | null =
    match?.[1] === 'x64' ? 'x64' : match?.[1] === 'arm64' ? 'arm64' : null
  if (!arch) {
    return null
  }
  return { version, target, arch }
}

export async function safeRealpath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

export async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink()
  } catch {
    return false
  }
}

export async function hasValidOrcadReleaseTree(releaseRoot: string): Promise<boolean> {
  const checks = await Promise.all([
    pathExists(join(releaseRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))),
    pathExists(join(releaseRoot, 'orcad', ORCAD_SERVER_ENTRY_FILENAME)),
    pathExists(join(releaseRoot, 'orcad', ...ORCAD_CLI_ENTRY_FILENAME.split('/'))),
    pathExists(join(releaseRoot, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)),
    isDirectory(join(releaseRoot, 'runtimes'))
  ])
  return checks.every(Boolean)
}

/** Verify a versioned release directory has matching VERSION, complete tree, and executable launcher. */
export async function isValidMatchingOrcadRelease(
  releaseRoot: string,
  expectedVersion: string,
  expectedArch: OrcadTarballArch
): Promise<boolean> {
  const versionContent = await readFile(join(releaseRoot, 'VERSION'), 'utf8').catch(() => null)
  if (versionContent === null) {
    return false
  }
  const parsed = parseOrcadTarballVersionFile(versionContent)
  if (!parsed || parsed.version !== expectedVersion || parsed.arch !== expectedArch) {
    return false
  }
  if (!(await hasValidOrcadReleaseTree(releaseRoot))) {
    return false
  }
  try {
    await access(join(releaseRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')), constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Identify a Linux server-only tarball install (flat or versioned) from its release directory. */
export async function detectOrcadTarballInstall(
  releaseRoot: string
): Promise<OrcadTarballInstall | null> {
  const resolvedRelease = await safeRealpath(releaseRoot)
  const versionContent = await readFile(join(resolvedRelease, 'VERSION'), 'utf8').catch(() => null)
  if (versionContent === null) {
    return null
  }
  const parsed = parseOrcadTarballVersionFile(versionContent)
  if (!parsed || !(await hasValidOrcadReleaseTree(resolvedRelease))) {
    return null
  }
  const parent = dirname(resolvedRelease)
  const installCandidate = dirname(parent)
  if (
    basename(parent) === ORCAD_TARBALL_RELEASES_DIR &&
    (await isSymlink(join(installCandidate, ORCAD_TARBALL_CURRENT_LINK))) &&
    (await pathExists(join(installCandidate, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))))
  ) {
    return {
      layout: 'versioned',
      installRoot: installCandidate,
      releaseRoot: resolvedRelease,
      ...parsed
    }
  }
  return {
    layout: 'flat',
    installRoot: resolvedRelease,
    releaseRoot: resolvedRelease,
    ...parsed
  }
}

export async function isOrcadTarballWritable(installRoot: string): Promise<boolean> {
  try {
    await access(installRoot, constants.W_OK)
    await access(join(installRoot, 'bin'), constants.W_OK)
    const releasesPath = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
    try {
      await access(releasesPath, constants.W_OK)
    } catch (error) {
      if (!isEnoent(error)) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export async function resolveOrcadCurrentReleasePath(installRoot: string): Promise<string | null> {
  const linkPath = join(installRoot, ORCAD_TARBALL_CURRENT_LINK)
  if (!(await isSymlink(linkPath))) {
    return null
  }
  try {
    return await realpath(linkPath)
  } catch {
    return null
  }
}

export function isValidOrcadReleaseRelativeTarget(targetRelative: string): boolean {
  const prefix = `${ORCAD_TARBALL_RELEASES_DIR}/`
  if (!targetRelative.startsWith(prefix)) {
    return false
  }
  const versionSegment = targetRelative.slice(prefix.length)
  return (
    !versionSegment.includes('/') &&
    !versionSegment.includes('\\') &&
    isSafeOrcadReleaseVersion(versionSegment)
  )
}

export const STABLE_ORCAD_LAUNCHER_EXEC_LINE = `exec "$root/${ORCAD_TARBALL_CURRENT_LINK}/${ORCAD_TARBALL_LAUNCHER_REL}" "$@"`

export function renderStableOrcadLauncher(): string {
  return `#!/bin/sh
# Orca server stable launcher: delegates to the active release under current/.
set -e
self=$0
if command -v readlink >/dev/null 2>&1 && resolved=$(readlink -f -- "$self" 2>/dev/null); then
  self=$resolved
fi
root=$(CDPATH= cd -- "$(dirname -- "$self")/.." && pwd -P)
${STABLE_ORCAD_LAUNCHER_EXEC_LINE}
`
}

export async function isStableOrcadLauncher(installRoot: string): Promise<boolean> {
  const content = await readFile(
    join(installRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')),
    'utf8'
  ).catch(() => null)
  return content !== null && content.includes(STABLE_ORCAD_LAUNCHER_EXEC_LINE)
}

export async function writeStableOrcadLauncher(installRoot: string): Promise<void> {
  const launcherPath = join(installRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
  const temporaryPath = `${launcherPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  await mkdir(dirname(launcherPath), { recursive: true })
  try {
    await writeFile(temporaryPath, renderStableOrcadLauncher(), { mode: 0o755 })
    await chmod(temporaryPath, 0o755)
    await rename(temporaryPath, launcherPath)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

/** Atomically point `<installRoot>/current` at `releases/<version>`. */
export async function switchOrcadCurrentRelease(
  installRoot: string,
  targetRelative: string
): Promise<void> {
  if (!isValidOrcadReleaseRelativeTarget(targetRelative)) {
    throw new Error(`Invalid Orca release target: ${targetRelative}`)
  }
  const targetDir = join(installRoot, ...targetRelative.split('/'))
  await access(join(targetDir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')), constants.X_OK)
  const linkPath = join(installRoot, ORCAD_TARBALL_CURRENT_LINK)
  const temporaryLink = join(
    installRoot,
    `.${ORCAD_TARBALL_CURRENT_LINK}-${process.pid}-${randomUUID().slice(0, 8)}`
  )
  try {
    await symlink(targetRelative, temporaryLink)
    await rename(temporaryLink, linkPath)
  } catch (error) {
    await rm(temporaryLink, { force: true }).catch(() => undefined)
    throw error
  }
}
