import { normalizeRepoBadgeColor } from '../../repository/appearance/repo-badge-color'
import {
  sanitizeRepoIcon,
  sanitizeRepoMonogramText,
  type RepoIcon
} from '../../repository/appearance/repo-icon'

type FolderIcon = Extract<RepoIcon, { type: 'lucide' | 'emoji' | 'letters' }>
type Folder = {
  id: string
  name: string
  folded: boolean
  keys: string[]
  icon?: FolderIcon
  color?: string
}
export type BotFolderMirror = {
  /** Only desktop handoff sees pending folds. Normalization drops them before bots.list. */
  folders: (Folder & { handoffFolded?: boolean })[]
}

export const BOT_FOLDER_FOLD_PREFIX = 'bot-folder:'

/** A folder's fold in windows other than main, kept with that window's other folds. */
export const botFolderFoldKey = (id: string): string => `${BOT_FOLDER_FOLD_PREFIX}${id}`

export function botFolderHandoffKeys(mirror: BotFolderMirror | undefined): string[] {
  return (mirror?.folders ?? []).flatMap(({ id, folded, handoffFolded }) =>
    (handoffFolded ?? folded) ? [botFolderFoldKey(id)] : []
  )
}

export function pendingBotFolderFolds(mirror: BotFolderMirror | undefined) {
  return (mirror?.folders ?? []).flatMap(({ id, handoffFolded }) =>
    handoffFolded === undefined ? [] : [[id, handoffFolded] as const]
  )
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

const atMost = (value: unknown, length: number): string | undefined =>
  typeof value === 'string' && value.length <= length ? value : undefined

function readIcon(raw: unknown, pictureName?: string): FolderIcon | undefined {
  const value: Record<string, unknown> =
    typeof raw === 'string' ? { type: 'lucide', name: raw } : Object(raw)
  if (value.type === 'image') {
    const text = sanitizeRepoMonogramText(pictureName?.toUpperCase())
    return text ? { type: 'letters', text } : undefined
  }
  const icon = sanitizeRepoIcon({
    type: value.type,
    name: atMost(value.name, 40),
    emoji: atMost(value.emoji, 16),
    text: atMost(value.text, 32)
  })
  return icon && icon.type !== 'image' ? icon : undefined
}

export function normalizeBotFolderMirror(raw: unknown): BotFolderMirror {
  return readMirror(raw, false)
}

/** Only the desktop writer turns an uploaded picture into its folder's initials. */
function readMirror(raw: unknown, pictureInitials: boolean): BotFolderMirror {
  const folders: Folder[] = []
  if (!raw || typeof raw !== 'object' || !('folders' in raw) || !Array.isArray(raw.folders)) {
    return { folders }
  }
  const ids = new Set<string>()
  const claimed = new Set<string>()
  for (const folder of raw.folders) {
    if (folders.length >= 100) {
      break
    }
    if (!folder || typeof folder !== 'object') {
      continue
    }
    const { id, name, folded, keys } = folder
    if (!validId(id) || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      continue
    }
    ids.add(id)
    const members: string[] = []
    for (const key of Array.isArray(keys) ? keys : []) {
      if (claimed.size >= 2000) {
        break
      }
      if (validId(key) && !claimed.has(key)) {
        claimed.add(key)
        members.push(key)
      }
    }
    const label = Array.from(name.trim().slice(0, 200)).slice(0, 100).join('')
    const icon = readIcon(folder.icon, pictureInitials ? label : undefined)
    const color = normalizeRepoBadgeColor(atMost(folder.color, 7))
    folders.push({
      id,
      name: label,
      folded: folded === true,
      keys: members,
      ...(icon && { icon }),
      ...(color && { color })
    })
  }
  return { folders }
}

export function botFolderMirrorOf(layout: {
  folders: readonly (Omit<Folder, 'keys' | 'icon'> & {
    keys: readonly string[]
    icon?: string | RepoIcon
  })[]
}): BotFolderMirror {
  return readMirror(layout, true)
}

export function arrangeByFolders<T>(
  rows: readonly T[],
  mirror: BotFolderMirror | undefined,
  keyOf: (row: T) => string | null
): { loose: T[]; folders: (Omit<Folder, 'keys'> & { rows: T[] })[] } {
  const loose: T[] = []
  const destinations = new Map<string, T[]>()
  const folders = (mirror?.folders ?? []).map(({ keys, ...folder }) => {
    const members: T[] = []
    for (const key of keys) {
      destinations.set(key, members)
    }
    return { ...folder, rows: members }
  })
  for (const row of rows) {
    const key = keyOf(row)
    const bucket = key === null ? loose : (destinations.get(key) ?? loose)
    bucket.push(row)
  }
  return { loose, folders: folders.filter((folder) => folder.rows.length > 0) }
}
