/** Edits to the Factory plugin's `organisations` setting. Every other entry and field is kept as it was. */

export type OrganisationDraft = { name: string; engineUrl: string; engineTokenFile: string }

export type OrganisationDraftProblem =
  | 'name-missing'
  | 'name-taken'
  | 'address-invalid'
  | 'address-taken'
  | 'token-file-missing'
  | 'token-file-not-a-path'
  /** The saved list cannot be read, so writing it would lose what is there. */
  | 'list-unreadable'

type SavedSettings = { organisations: unknown; engineUrl: unknown }
type Entry = Record<string, unknown>

export function orgIdFromName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'org'
  )
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

// The plugin also accepts the list itself instead of its JSON text.
function readEntries(saved: unknown): Entry[] | null {
  if (saved === undefined || saved === null || (typeof saved === 'string' && !saved.trim())) {
    return []
  }
  try {
    const parsed: unknown = typeof saved === 'string' ? JSON.parse(saved) : saved
    return Array.isArray(parsed) &&
      parsed.every((entry) => typeof entry === 'object' && entry !== null && !Array.isArray(entry))
      ? parsed
      : null
  } catch {
    return null
  }
}

function parseAddress(value: string): URL | null {
  try {
    const url = new URL(value)
    // Credentials in the address would be shown wherever the address is.
    const plain = !url.username && !url.password && !url.search && !url.hash
    return /^https?:$/.test(url.protocol) && plain ? url : null
  } catch {
    return null
  }
}

const sameAddress = (a: string, b: string): boolean => {
  const [left, right] = [parseAddress(a), parseAddress(b)]
  return left && right
    ? left.href.replace(/\/+$/, '') === right.href.replace(/\/+$/, '')
    : a.trim() === b.trim()
}

// An entry without a name is listed under its address.
const nameOf = (entry: Entry): string =>
  text(entry.name) || (parseAddress(text(entry.engineUrl))?.host ?? text(entry.engineUrl))

const FILE_PATH = /^(?:~?[\\/]|[a-z]:[\\/])/i

/** The new value of `organisations`, or why nothing may be written. `replaces` names the entry to edit. */
export function saveOrganisationEntry(
  saved: SavedSettings,
  draft: OrganisationDraft,
  replaces?: string
): { value: string } | { problem: OrganisationDraftProblem } {
  const name = draft.name.trim()
  const engineUrl = draft.engineUrl.trim()
  const engineTokenFile = draft.engineTokenFile.trim()
  const entries = readEntries(saved.organisations)
  if (!entries) {
    return { problem: 'list-unreadable' }
  }
  if (!name) {
    return { problem: 'name-missing' }
  }
  const edited = entries.findIndex((entry) => replaces !== undefined && nameOf(entry) === replaces)
  const single = text(saved.engineUrl)
  const others = [
    ...entries.filter((_, index) => index !== edited),
    ...(single ? [{ engineUrl: single }] : [])
  ]
  // Organisations are looked up by name and by this id, so neither may repeat.
  if (others.some((entry) => orgIdFromName(nameOf(entry)) === orgIdFromName(name))) {
    return { problem: 'name-taken' }
  }
  if (!parseAddress(engineUrl)) {
    return { problem: 'address-invalid' }
  }
  if (others.some((entry) => sameAddress(text(entry.engineUrl), engineUrl))) {
    return { problem: 'address-taken' }
  }
  if (!engineTokenFile) {
    return { problem: 'token-file-missing' }
  }
  // A token pasted here would be saved and shown in Settings.
  if (!FILE_PATH.test(engineTokenFile)) {
    return { problem: 'token-file-not-a-path' }
  }
  const next = { name, engineUrl, engineTokenFile }
  const list =
    edited === -1
      ? [...entries, next]
      : entries.map((entry, index) => (index === edited ? { ...entry, ...next } : entry))
  return { value: JSON.stringify(list, null, 2) }
}

export function readOrganisationEntry(
  organisations: unknown,
  name: string
): OrganisationDraft | null {
  const entry = readEntries(organisations)?.find((candidate) => nameOf(candidate) === name)
  return entry
    ? { name, engineUrl: text(entry.engineUrl), engineTokenFile: text(entry.engineTokenFile) }
    : null
}

/** Null when the list cannot be read or has no such entry. */
export function removeOrganisationEntry(organisations: unknown, name: string): string | null {
  const entries = readEntries(organisations)
  const kept = entries?.filter((entry) => nameOf(entry) !== name)
  if (!entries || !kept || kept.length === entries.length) {
    return null
  }
  return kept.length === 0 ? '' : JSON.stringify(kept, null, 2)
}

export type OrganisationSignOutPlan = {
  /** In this order; null deletes the key. */
  writes: { key: 'engineUrl' | 'engineTokenFile' | 'organisations'; value: string | null }[]
  /** Organisations still saved on this computer afterwards. */
  left: number
}

/**
 * The writes that make this computer forget one organisation. Null when the list cannot be read or
 * has no such organisation. Only the token file's path goes: the file is the user's own.
 */
export function planOrganisationSignOut(
  saved: SavedSettings,
  organisation: { name: string; engineUrl: string }
): OrganisationSignOutPlan | null {
  const entries = readEntries(saved.organisations)
  if (!entries) {
    return null
  }
  const matches = (entry: Entry): boolean =>
    nameOf(entry) === organisation.name && text(entry.engineUrl) === organisation.engineUrl
  const kept = entries.filter((entry) => !matches(entry))
  const removed = kept.length < entries.length
  const single = text(saved.engineUrl)
  const singleListed = kept.some((entry) => text(entry.engineUrl) === single)
  // Left behind, the single-engine fields would bring the organisation back.
  const clearsSingle =
    single === organisation.engineUrl &&
    !singleListed &&
    (removed || nameOf({ engineUrl: single }) === organisation.name)
  if (!removed && !clearsSingle) {
    return null
  }
  return {
    writes: [
      ...(clearsSingle
        ? ([
            { key: 'engineUrl', value: null },
            { key: 'engineTokenFile', value: null }
          ] as const)
        : []),
      ...(removed
        ? ([
            { key: 'organisations', value: kept.length ? JSON.stringify(kept, null, 2) : null }
          ] as const)
        : [])
    ],
    left:
      kept.filter((entry) => text(entry.engineUrl)).length +
      (single && !clearsSingle && !singleListed ? 1 : 0)
  }
}
