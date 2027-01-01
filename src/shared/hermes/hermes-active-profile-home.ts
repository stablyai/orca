// Shared so Orca's CLI finds a chat's published files where its host wrote them.
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { HERMES_PROFILE_NAME } from '../agent-launch/startup/hermes-profile'
import { mapWithConcurrency } from '../concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '../errors/definitive-filesystem-absence'

/**
 * The profile folder Hermes runs from `home`. Hermes trusts a `HERMES_HOME` inside `profiles/`;
 * for its root it follows the sticky `active_profile`, which `hermes profile use` changes.
 */
export async function resolveHermesActiveProfileHome(home: string): Promise<string> {
  if (basename(dirname(home)) === 'profiles') {
    return home
  }
  const name = await readFile(join(home, 'active_profile'), 'utf-8').then(
    hermesActiveProfileName,
    () => null
  )
  if (!name) {
    return home
  }
  const profile = join(home, 'profiles', name)
  return (await isFolder(profile)) ? profile : home
}

const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (entry) => entry.isDirectory(),
    () => false
  )

export const HERMES_PROFILE_IDENTITY_FILES: readonly string[] = [
  'config.yaml',
  '.env',
  'SOUL.md',
  'profile.yaml',
  'auth.json',
  'state.db'
]

export const MAX_HERMES_PROFILES = 32
const MAX_PROFILE_SCAN_CANDIDATES = 256
const PROFILE_LIVENESS_CONCURRENCY = 8

/** Hermes' `named_profile_is_live`, which `-p` requires: a folder with a profile's identity files
 *  and no `profiles/.deleted/<name>` tombstone. A leftover shell is not a profile. */
export async function hermesProfileIsLive(profileHome: string): Promise<boolean> {
  const tombstone = join(dirname(profileHome), '.deleted', basename(profileHome))
  const [folder, deleted, ...identity] = await Promise.all([
    isFolder(profileHome),
    stat(tombstone).then(
      () => true,
      (error: unknown) => !isDefinitiveAbsence(error)
    ),
    ...HERMES_PROFILE_IDENTITY_FILES.map((file) =>
      lstat(join(profileHome, file)).then(
        (entry) => entry.isFile() || entry.isSymbolicLink(),
        () => false
      )
    )
  ])
  return folder && !deleted && identity.includes(true)
}

/** The named profile a root's `active_profile` file selects; null when the root runs itself.
 *  Lowercased like Hermes' `normalize_profile_name`, since profile dirs are stored lowercase. */
export function hermesActiveProfileName(text: string): string | null {
  const name = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trim().toLowerCase()
  return name && name !== 'default' && /^\w[\w.-]*$/u.test(name) ? name : null
}

/** Live named profile homes under `<root>/profiles/`, deterministically ordered and capped. */
export async function listLiveHermesProfileHomes(roots: readonly string[]): Promise<string[]> {
  const perRoot = await Promise.all(
    roots.map(async (root) => {
      const profilesDir = join(root, 'profiles')
      const entries = await readdir(profilesDir, { withFileTypes: true }).catch(() => [])
      return entries
        .filter(
          (entry) =>
            entry.isDirectory() &&
            !entry.isSymbolicLink() &&
            entry.name !== 'default' &&
            HERMES_PROFILE_NAME.test(entry.name)
        )
        .map((entry) => entry.name)
        .sort()
        .slice(0, MAX_PROFILE_SCAN_CANDIDATES)
        .map((name) => join(profilesDir, name))
    })
  )
  const candidates = [...new Set(perRoot.flat())]
  if (candidates.length === 0) {
    return []
  }
  const live = await mapWithConcurrency(candidates, PROFILE_LIVENESS_CONCURRENCY, (home) =>
    hermesProfileIsLive(home)
  )
  return candidates.filter((_, index) => live[index]).slice(0, MAX_HERMES_PROFILES)
}
