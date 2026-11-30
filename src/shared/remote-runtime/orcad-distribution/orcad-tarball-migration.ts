import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { access, cp, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import { isProcessAlive } from '../serve-supervisor/serve-bundle-coordination'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  hasValidOrcadReleaseTreeSync,
  isSafeOrcadReleaseVersion,
  isStableOrcadLauncherSync,
  resolveOrcadCurrentReleasePath,
  safeRealpathSync,
  switchOrcadCurrentRelease,
  writeStableOrcadLauncher
} from './orcad-tarball-layout'
import { readOrcadUpdateStateSync } from './orcad-tarball-update-state'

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
  await switchOrcadCurrentRelease(installRoot, targetRelative)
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

function collectLiveProtectedReleases(
  installRoot: string,
  releasesDir: string,
  extra?: () => readonly string[]
): Set<string> {
  const protectedNames = new Set<string>()
  const currentResolved = resolveOrcadCurrentReleasePath(installRoot)
  if (currentResolved && dirname(currentResolved) === safeRealpathSync(releasesDir)) {
    const currentName = basename(currentResolved)
    if (isSafeOrcadReleaseVersion(currentName)) {
      protectedNames.add(currentName)
    }
  }
  const state = readOrcadUpdateStateSync(installRoot)
  if (state) {
    for (const rel of [state.targetRelease, state.previousRelease]) {
      const name = basename(rel)
      if (isSafeOrcadReleaseVersion(name)) {
        protectedNames.add(name)
      }
    }
  }
  for (const version of extra?.() ?? []) {
    if (isSafeOrcadReleaseVersion(version)) {
      protectedNames.add(version)
    }
  }
  return protectedNames
}

/** Bound retained release directories while always preserving live `current`, state, and active versions. */
export async function pruneOrcadReleases(
  installRoot: string,
  input: {
    activeVersion: string
    pendingVersion?: string | null
    previousVersion?: string | null
    protectedVersions?: () => readonly string[]
    shouldContinue?: () => boolean
  }
): Promise<void> {
  if (input.shouldContinue?.() === false) {
    return
  }
  const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
  const releaseNames = (await readdir(releasesDir).catch(() => [])).filter((name) =>
    isSafeOrcadReleaseVersion(name)
  )
  if (releaseNames.length === 0) {
    return
  }
  const keep = new Set<string>([
    input.activeVersion,
    ...collectLiveProtectedReleases(installRoot, releasesDir, input.protectedVersions)
  ])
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
    if (input.shouldContinue?.() === false) {
      return
    }
    if (keep.has(name)) {
      continue
    }
    // Re-check live pointers right before removal so concurrent installs or profiles never lose their target.
    if (collectLiveProtectedReleases(installRoot, releasesDir, input.protectedVersions).has(name)) {
      continue
    }
    await rm(join(releasesDir, name), { recursive: true, force: true }).catch(() => undefined)
  }
}

/** After the new version passes health, remove migrated flat leftovers and prune releases beyond current + previous. */
export async function cleanupAfterHealthyOrcadUpdate(
  installRoot: string,
  activeVersion: string,
  keepPreviousVersion?: string,
  options?: {
    protectedVersions?: () => readonly string[]
    shouldContinue?: () => boolean
  }
): Promise<void> {
  const activeDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR, activeVersion)
  const isActiveStillCurrent = (): boolean => {
    if (options?.shouldContinue?.() === false) {
      return false
    }
    const currentResolved = resolveOrcadCurrentReleasePath(installRoot)
    return currentResolved !== null && currentResolved === safeRealpathSync(activeDir)
  }
  if (!isActiveStillCurrent()) {
    return
  }
  const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
  await removeOrphanedOrcadStagingDirs(releasesDir)
  for (const entry of FLAT_ROOT_CLEANUP_ENTRIES) {
    if (!isActiveStillCurrent() || !isStableOrcadLauncherSync(installRoot)) {
      return
    }
    await rm(join(installRoot, entry), { recursive: true, force: true }).catch(() => undefined)
  }
  if (!isActiveStillCurrent()) {
    return
  }
  await pruneOrcadReleases(installRoot, {
    activeVersion,
    previousVersion: keepPreviousVersion,
    protectedVersions: options?.protectedVersions,
    shouldContinue: isActiveStillCurrent
  })
}
