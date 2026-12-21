// Shared so Orca's CLI finds a chat's published files where its host wrote them.
import { lstat, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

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

/** Hermes' `named_profile_is_live`, which `-p` requires: a folder with a profile's identity files
 *  and no `profiles/.deleted/<name>` tombstone. A leftover shell is not a profile. */
export async function hermesProfileIsLive(profileHome: string): Promise<boolean> {
  const tombstone = join(dirname(profileHome), '.deleted', basename(profileHome))
  const [folder, deleted, ...identity] = await Promise.all([
    isFolder(profileHome),
    stat(tombstone).then(
      () => true,
      () => false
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
