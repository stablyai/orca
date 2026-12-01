// Shared so Orca's CLI finds a chat's published files where its host wrote them.
import { readFile, stat } from 'node:fs/promises'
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
  const exists = await stat(profile).then(
    (entry) => entry.isDirectory(),
    () => false
  )
  return exists ? profile : home
}

/** The named profile a root's `active_profile` file selects; null when the root runs itself.
 *  Lowercased like Hermes' `normalize_profile_name`, since profile dirs are stored lowercase. */
export function hermesActiveProfileName(text: string): string | null {
  const name = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trim().toLowerCase()
  return name && name !== 'default' && /^\w[\w.-]*$/u.test(name) ? name : null
}
