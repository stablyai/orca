import { normalizeRepoBadgeColor } from '../repository/appearance/repo-badge-color'
import { botFolderId, indexBotFolders, sanitizeBotFolderMembership } from './bot-folder-tree'
import {
  sanitizeRepoIcon,
  sanitizeRepoMonogramText,
  type RepoIcon
} from '../repository/appearance/repo-icon'

type FolderIcon = Extract<RepoIcon, { type: 'lucide' | 'emoji' | 'letters' }>
type Folder = {
  id: string
  name: string
  folded: boolean
  keys: string[]
  icon?: FolderIcon
  color?: string
}
export type BotFolderMirror = { folders: Folder[] }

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
  return { folders: sanitizeBotFolderMembership(folders).folders }
}

export function botFolderMirrorOf(layout: {
  folders: readonly (Omit<Folder, 'keys' | 'icon'> & {
    keys: readonly string[]
    icon?: string | RepoIcon
  })[]
}): BotFolderMirror {
  return readMirror(layout, true)
}

export type ArrangedBotFolder<T> = Omit<Folder, 'keys'> & {
  rows: T[]
  children: ArrangedBotFolder<T>[]
}

export function arrangeByFolders<T>(
  rows: readonly T[],
  mirror: BotFolderMirror | undefined,
  keyOf: (row: T) => string | null
): { loose: T[]; folders: ArrangedBotFolder<T>[] } {
  const loose: T[] = []
  const { byId, byKey, roots } = indexBotFolders(mirror?.folders ?? [])
  const buckets = new Map<Folder, T[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const folder = key === null ? undefined : byKey.get(key)
    if (!folder) {
      loose.push(row)
      continue
    }
    const members = buckets.get(folder)
    if (members) {
      members.push(row)
    } else {
      buckets.set(folder, [row])
    }
  }
  function collect(folder: Folder): ArrangedBotFolder<T>[] {
    const { keys, ...appearance } = folder
    const children = keys.flatMap((key) => {
      const id = botFolderId(key)
      const child = id === undefined ? undefined : byId.get(id)
      return child ? collect(child) : []
    })
    const members = buckets.get(folder) ?? []
    return members.length || children.length ? [{ ...appearance, rows: members, children }] : []
  }
  return { loose, folders: roots.flatMap(collect) }
}
