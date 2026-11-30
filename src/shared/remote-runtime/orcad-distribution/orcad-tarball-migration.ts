import { randomUUID } from 'node:crypto'
import { access, constants, cp, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import { isProcessAlive } from '../serve-supervisor/serve-bundle-coordination'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  hasValidOrcadReleaseTree,
  isSafeOrcadReleaseVersion,
  isStableOrcadLauncher,
  pathExists,
  resolveOrcadCurrentReleasePath,
  safeRealpath,
  switchOrcadCurrentRelease,
  writeStableOrcadLauncher
} from './orcad-tarball-layout'
import { listLiveOrcadLeasedReleases, withOrcadInstallLock } from './orcad-tarball-lock'
import { readOrcadUpdateState } from './orcad-tarball-update-state'

const FLAT_RELEASE_ENTRIES = ['bin', 'orcad', 'out', 'runtimes', 'VERSION', 'LICENSE'] as const
const FLAT_ROOT_CLEANUP_ENTRIES = ['orcad', 'out', 'runtimes', 'VERSION', 'LICENSE'] as const

/** Snapshot a flat tarball install into `releases/<version>` behind `current` and the stable launcher (caller holds install lock). */
export async function migrateFlatOrcadInstallUnlocked(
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
  // Reuse an already-valid immutable release directory if present.
  if (!(await hasValidOrcadReleaseTree(targetDir))) {
    // Never snapshot an already-delegating root launcher into a versioned release directory.
    if (await isStableOrcadLauncher(installRoot)) {
      throw new Error(
        'Cannot snapshot flat install because root launcher already delegates to current'
      )
    }
    const stagingDir = join(releasesDir, `.migrate-${process.pid}-${randomUUID().slice(0, 8)}`)
    await mkdir(stagingDir, { recursive: true, mode: 0o755 })
    try {
      for (const entry of FLAT_RELEASE_ENTRIES) {
        const source = join(installRoot, entry)
        if (await pathExists(source)) {
          await cp(source, join(stagingDir, entry), {
            recursive: true,
            verbatimSymlinks: true,
            mode: constants.COPYFILE_FICLONE
          })
        }
      }
      if (!(await hasValidOrcadReleaseTree(stagingDir))) {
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

export async function migrateFlatOrcadInstall(
  installRoot: string,
  currentVersion: string
): Promise<string> {
  return withOrcadInstallLock(installRoot, () =>
    migrateFlatOrcadInstallUnlocked(installRoot, currentVersion)
  )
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

async function collectLiveProtectedReleases(
  installRoot: string,
  releasesDir: string,
  checkAlive: (pid: number) => boolean,
  extra?: () => readonly string[]
): Promise<Set<string>> {
  const protectedNames = new Set<string>()
  const [currentResolved, releasesResolved, state, liveLeases] = await Promise.all([
    resolveOrcadCurrentReleasePath(installRoot),
    safeRealpath(releasesDir),
    readOrcadUpdateState(installRoot),
    listLiveOrcadLeasedReleases(installRoot, checkAlive)
  ])
  if (currentResolved && dirname(currentResolved) === releasesResolved) {
    const currentName = basename(currentResolved)
    if (isSafeOrcadReleaseVersion(currentName)) {
      protectedNames.add(currentName)
    }
  }
  if (state) {
    for (const rel of [state.targetRelease, state.previousRelease]) {
      const name = basename(rel)
      if (isSafeOrcadReleaseVersion(name)) {
        protectedNames.add(name)
      }
    }
  }
  const releasePrefix = `${ORCAD_TARBALL_RELEASES_DIR}/`
  for (const key of liveLeases) {
    if (key.startsWith(releasePrefix)) {
      const name = key.slice(releasePrefix.length)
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

export type PruneOrcadReleasesInput = {
  activeVersion: string
  pendingVersion?: string | null
  previousVersion?: string | null
  protectedVersions?: () => readonly string[]
  shouldContinue?: () => boolean
  checkAlive?: (pid: number) => boolean
}

/** Bound retained release directories while preserving live `current`, leases, state, and active versions (caller holds install lock). */
export async function pruneOrcadReleasesUnlocked(
  installRoot: string,
  input: PruneOrcadReleasesInput
): Promise<void> {
  if (input.shouldContinue?.() === false) {
    return
  }
  const checkAlive = input.checkAlive ?? isProcessAlive
  const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
  const releaseNames = (await readdir(releasesDir).catch(() => [])).filter((name) =>
    isSafeOrcadReleaseVersion(name)
  )
  if (releaseNames.length === 0) {
    return
  }
  const keep = new Set<string>([
    input.activeVersion,
    ...(await collectLiveProtectedReleases(
      installRoot,
      releasesDir,
      checkAlive,
      input.protectedVersions
    ))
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
    const liveProtected = await collectLiveProtectedReleases(
      installRoot,
      releasesDir,
      checkAlive,
      input.protectedVersions
    )
    if (liveProtected.has(name)) {
      continue
    }
    await rm(join(releasesDir, name), { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function pruneOrcadReleases(
  installRoot: string,
  input: PruneOrcadReleasesInput
): Promise<void> {
  return withOrcadInstallLock(installRoot, () => pruneOrcadReleasesUnlocked(installRoot, input), {
    checkAlive: input.checkAlive
  })
}

/** Remove migrated flat leftovers (only when no live process runs from the flat root) and prune releases beyond current + previous. */
export async function cleanupAfterHealthyOrcadUpdate(
  installRoot: string,
  activeVersion: string,
  keepPreviousVersion?: string,
  options?: {
    protectedVersions?: () => readonly string[]
    shouldContinue?: () => boolean
    checkAlive?: (pid: number) => boolean
  }
): Promise<void> {
  const checkAlive = options?.checkAlive ?? isProcessAlive
  await withOrcadInstallLock(
    installRoot,
    async () => {
      const activeDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR, activeVersion)
      const isActiveStillCurrent = async (): Promise<boolean> => {
        if (options?.shouldContinue?.() === false) {
          return false
        }
        const [currentResolved, activeResolved] = await Promise.all([
          resolveOrcadCurrentReleasePath(installRoot),
          safeRealpath(activeDir)
        ])
        return currentResolved !== null && currentResolved === activeResolved
      }
      if (!(await isActiveStillCurrent())) {
        return
      }
      const releasesDir = join(installRoot, ORCAD_TARBALL_RELEASES_DIR)
      await removeOrphanedOrcadStagingDirs(releasesDir, checkAlive)
      const liveLeases = await listLiveOrcadLeasedReleases(installRoot, checkAlive)
      if (!liveLeases.has('flat') && (await isStableOrcadLauncher(installRoot))) {
        for (const entry of FLAT_ROOT_CLEANUP_ENTRIES) {
          if (!(await isActiveStillCurrent())) {
            return
          }
          await rm(join(installRoot, entry), { recursive: true, force: true }).catch(
            () => undefined
          )
        }
      }
      if (!(await isActiveStillCurrent())) {
        return
      }
      await pruneOrcadReleasesUnlocked(installRoot, {
        activeVersion,
        previousVersion: keepPreviousVersion,
        protectedVersions: options?.protectedVersions,
        shouldContinue: options?.shouldContinue,
        checkAlive
      })
    },
    { checkAlive }
  )
}
