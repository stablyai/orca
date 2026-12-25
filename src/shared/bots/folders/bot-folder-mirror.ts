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
/** `root`: the desktop's top-level order, `folder:<id>` tokens and bot keys; absent from an older desktop. */
export type BotFolderMirror = { folders: Folder[]; root?: string[] }

export const BOT_FOLDER_FOLD_PREFIX = 'bot-folder:'

/** A folder's fold in windows other than main, kept with that window's other folds. */
export const botFolderFoldKey = (id: string): string => `${BOT_FOLDER_FOLD_PREFIX}${id}`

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
  const root = readRoot(raw)
  return root ? { folders, root } : { folders }
}

function readRoot(raw: object): string[] | undefined {
  if (!('root' in raw) || !Array.isArray(raw.root)) {
    return undefined
  }
  const keys = new Set<string>()
  for (const key of raw.root) {
    if (validId(key)) {
      keys.add(key)
    }
    if (keys.size >= 4000) {
      break
    }
  }
  return keys.size > 0 ? [...keys] : undefined
}

export function botFolderMirrorOf(layout: {
  folders: readonly (Omit<Folder, 'keys' | 'icon'> & {
    keys: readonly string[]
    icon?: string | RepoIcon
  })[]
  loose: readonly string[]
}): BotFolderMirror {
  return { ...readMirror(layout, true), root: layoutRoot(layout) }
}

/** The desktop's own top-level order: leading folders, then the loose order, as `rootOrder` gives it. */
function layoutRoot(layout: {
  folders: readonly { id: string }[]
  loose: readonly string[]
}): string[] {
  const folderTokens = layout.loose.filter((key) => key.startsWith('folder:')).length
  const leading = Math.max(0, layout.folders.length - folderTokens)
  return [
    ...layout.folders.slice(0, leading).map((folder) => `folder:${folder.id}`),
    ...layout.loose
  ]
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
