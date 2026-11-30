import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync
} from 'node:fs'
import { access, chmod, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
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
  if (!match) {
    return null
  }
  return { version, target, arch: match[1] as OrcadTarballArch }
}

export function safeRealpathSync(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function isDirectorySync(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function isSymlinkSync(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

export function hasValidOrcadReleaseTreeSync(releaseRoot: string): boolean {
  return (
    existsSync(join(releaseRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))) &&
    existsSync(join(releaseRoot, 'orcad', ORCAD_SERVER_ENTRY_FILENAME)) &&
    existsSync(join(releaseRoot, 'orcad', ...ORCAD_CLI_ENTRY_FILENAME.split('/'))) &&
    existsSync(join(releaseRoot, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)) &&
    isDirectorySync(join(releaseRoot, 'runtimes'))
  )
}

/** Identify a Linux server-only tarball install (flat or versioned) from its release directory. */
export function detectOrcadTarballInstall(releaseRoot: string): OrcadTarballInstall | null {
  const resolvedRelease = safeRealpathSync(releaseRoot)
  let versionContent: string
  try {
    versionContent = readFileSync(join(resolvedRelease, 'VERSION'), 'utf8')
  } catch {
    return null
  }
  const parsed = parseOrcadTarballVersionFile(versionContent)
  if (!parsed || !hasValidOrcadReleaseTreeSync(resolvedRelease)) {
    return null
  }
  const parent = dirname(resolvedRelease)
  const installCandidate = dirname(parent)
  if (
    basename(parent) === ORCAD_TARBALL_RELEASES_DIR &&
    isSymlinkSync(join(installCandidate, ORCAD_TARBALL_CURRENT_LINK)) &&
    existsSync(join(installCandidate, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')))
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

export function isOrcadTarballWritableSync(installRoot: string): boolean {
  try {
    accessSync(installRoot, constants.W_OK)
    accessSync(join(installRoot, 'bin'), constants.W_OK)
    const releasesPath = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
    if (existsSync(releasesPath)) {
      accessSync(releasesPath, constants.W_OK)
    }
    return true
  } catch {
    return false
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
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export function resolveOrcadCurrentReleasePath(installRoot: string): string | null {
  const linkPath = join(installRoot, ORCAD_TARBALL_CURRENT_LINK)
  if (!isSymlinkSync(linkPath)) {
    return null
  }
  try {
    return realpathSync(linkPath)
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

export function isStableOrcadLauncherSync(installRoot: string): boolean {
  try {
    const content = readFileSync(
      join(installRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')),
      'utf8'
    )
    return content.includes(STABLE_ORCAD_LAUNCHER_EXEC_LINE)
  } catch {
    return false
  }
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
