import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { access, cp, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import { isProcessAlive } from '../serve-supervisor/serve-bundle-coordination'
import {
  ORCAD_TARBALL_CURRENT_LINK,
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  hasValidOrcadReleaseTreeSync,
  isSafeOrcadReleaseVersion,
  isStableOrcadLauncherSync,
  isSymlinkSync,
  resolveOrcadCurrentReleasePath,
  safeRealpathSync,
  switchOrcadCurrentRelease,
  writeStableOrcadLauncher
} from './orcad-tarball-layout'

const FLAT_RELEASE_ENTRIES = ['bin', 'orcad', 'out', 'runtimes', 'VERSION', 'LICENSE'] as const
const FLAT_ROOT_CLEANUP_ENTRIES = ['orcad', 'out', 'runtimes', 'VERSION', 'LICENSE'] as const

/** Snapshot a flat tarball install into `releases/<version>` behind `current` and the stable launcher. */
export async function migrateFlatOrcadInstall(
  installRoot: string,
  currentVersion: string
): Promise<string> {
  if (!isSafeOrcadReleaseVersion(currentVersion)) {
    throw new Error(`Invalid current Orca version for migration: ${currentVersion}`)
  }
  const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
  await mkdir(releasesDir, { recursive: true, mode: 0o755 })
  const targetRelative = `${ORCAD_TARBALL_RELEASES_DIR}/${currentVersion}`
  const targetDir = join(releasesDir, currentVersion)
  if (!hasValidOrcadReleaseTreeSync(targetDir)) {
    // Never snapshot an already-delegating root launcher into a versioned release directory.
    if (isStableOrcadLauncherSync(installRoot)) {
      throw new Error(
        'Cannot snapshot flat install because root launcher already delegates to current'
      )
    }
    const stagingDir = join(releasesDir, `.migrate-${process.pid}-${randomUUID().slice(0, 8)}`)
    await mkdir(stagingDir, { recursive: true, mode: 0o755 })
    try {
      for (const entry of FLAT_RELEASE_ENTRIES) {
        const source = join(installRoot, entry)
        if (existsSync(source)) {
          await cp(source, join(stagingDir, entry), {
            recursive: true,
            verbatimSymlinks: true,
            mode: constants.COPYFILE_FICLONE
          })
        }
      }
      if (!hasValidOrcadReleaseTreeSync(stagingDir)) {
        throw new Error('Flat install migration produced an incomplete release directory')
      }
      await access(join(stagingDir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')), constants.X_OK)
      await rm(targetDir, { recursive: true, force: true })
      await rename(stagingDir, targetDir)
    } catch (error) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }
  if (!isSymlinkSync(join(installRoot, ORCAD_TARBALL_CURRENT_LINK))) {
    await switchOrcadCurrentRelease(installRoot, targetRelative)
  }
  await writeStableOrcadLauncher(installRoot)
  return targetRelative
}

export async function removeOrphanedOrcadStagingDirs(
  releasesDir: string,
  checkAlive: (pid: number) => boolean = isProcessAlive
): Promise<void> {
  const entries = await readdir(releasesDir).catch(() => [])
  for (const name of entries) {
    const match = /^\.(?:staging|migrate)-(\d+)-/u.exec(name)
    if (!match) {
      continue
    }
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid <= 0 || !checkAlive(pid)) {
      await rm(join(releasesDir, name), { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/** Bound retained release directories to required versions plus at most one previous rollback version. */
export async function pruneOrcadReleases(
  installRoot: string,
  input: {
    activeVersion: string
    pendingVersion?: string | null
    previousVersion?: string | null
  }
): Promise<void> {
  const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
  const releaseNames = (await readdir(releasesDir).catch(() => [])).filter((name) =>
    isSafeOrcadReleaseVersion(name)
  )
  if (releaseNames.length === 0) {
    return
  }
  const keep = new Set<string>([input.activeVersion])
  if (input.pendingVersion && isSafeOrcadReleaseVersion(input.pendingVersion)) {
    keep.add(input.pendingVersion)
  }
  if (input.previousVersion && releaseNames.includes(input.previousVersion)) {
    keep.add(input.previousVersion)
  } else {
    // Keep at most one earlier rollback version beside the active release (never a superseded download).
    const rollbackCandidates = releaseNames
      .filter((name) => !keep.has(name) && compareAppVersions(name, input.activeVersion) < 0)
      .sort((left, right) => compareAppVersions(right, left))
    if (rollbackCandidates[0]) {
      keep.add(rollbackCandidates[0])
    }
  }
  for (const name of releaseNames) {
    if (!keep.has(name)) {
      await rm(join(releasesDir, name), { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/** After the new version passes health, remove migrated flat leftovers and prune releases beyond current + previous. */
export async function cleanupAfterHealthyOrcadUpdate(
  installRoot: string,
  activeVersion: string,
  keepPreviousVersion?: string
): Promise<void> {
  const activeDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR, activeVersion)
  const currentResolved = resolveOrcadCurrentReleasePath(installRoot)
  if (!currentResolved || currentResolved !== safeRealpathSync(activeDir)) {
    return
  }
  const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
  await removeOrphanedOrcadStagingDirs(releasesDir)
  for (const entry of FLAT_ROOT_CLEANUP_ENTRIES) {
    await rm(join(installRoot, entry), { recursive: true, force: true }).catch(() => undefined)
  }
  await pruneOrcadReleases(installRoot, {
    activeVersion,
    previousVersion: keepPreviousVersion
  })
}
