import { normalizeRepoBadgeColor } from '../../repository/appearance/repo-badge-color'
import {
  botFolderId,
  botFolderKey,
  indexBotFolders,
  sanitizeBotFolderMembership
} from './bot-folder-tree'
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
  childFolderIds?: string[]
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

export function botFolderMirrorKeys({ keys, childFolderIds }: Folder): readonly string[] {
  return childFolderIds ? [...keys, ...childFolderIds.map(botFolderKey)] : keys
}

/** Only the desktop writer turns an uploaded picture into its folder's initials. */
function readMirror(raw: unknown, pictureInitials: boolean): BotFolderMirror {
  if (!raw || typeof raw !== 'object' || !('folders' in raw) || !Array.isArray(raw.folders)) {
    return { folders: [] }
  }
  const candidates: { folder: Folder; keys: unknown; childFolderIds: unknown }[] = []
  const ids = new Set<string>()
  for (const rawFolder of raw.folders) {
    if (candidates.length >= 100) {
      break
    }
    if (!rawFolder || typeof rawFolder !== 'object') {
      continue
    }
    const { id, name, folded, keys, childFolderIds } = rawFolder
    if (!validId(id) || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      continue
    }
    ids.add(id)
    const label = Array.from(name.trim().slice(0, 200)).slice(0, 100).join('')
    const icon = readIcon(rawFolder.icon, pictureInitials ? label : undefined)
    const color = normalizeRepoBadgeColor(atMost(rawFolder.color, 7))
    candidates.push({
      folder: {
        id,
        name: label,
        folded: folded === true,
        keys: [],
        ...(icon && { icon }),
        ...(color && { color })
      },
      keys,
      childFolderIds
    })
  }
  const claimed = new Set<string>()
  let directMembers = 0
  const folders = candidates.map(({ folder, keys, childFolderIds }) => {
    const add = (key: string, child: string | undefined) => {
      if (claimed.has(key)) {
        return
      }
      if (child === undefined) {
        if (directMembers >= 2000) {
          return
        }
        directMembers++
      } else if (!ids.has(child)) {
        return
      }
      claimed.add(key)
      folder.keys.push(key)
    }
    for (const key of Array.isArray(keys) ? keys : []) {
      if (validId(key)) {
        add(key, botFolderId(key))
      }
    }
    for (const child of Array.isArray(childFolderIds) ? childFolderIds : []) {
      if (validId(child)) {
        add(botFolderKey(child), child)
      }
    }
    return folder
  })
  return {
    folders: sanitizeBotFolderMembership(folders).folders.map(({ keys, ...folder }) => {
      const direct: string[] = []
      const children: string[] = []
      for (const key of keys) {
        const child = botFolderId(key)
        if (child === undefined) {
          direct.push(key)
        } else {
          children.push(child)
        }
      }
      return { ...folder, keys: direct, ...(children.length && { childFolderIds: children }) }
    })
  }
}

export function botFolderMirrorOf(layout: {
  folders: readonly (Omit<Folder, 'keys' | 'icon'> & {
    keys: readonly string[]
    icon?: string | RepoIcon
  })[]
}): BotFolderMirror {
  return readMirror(layout, true)
}

export type ArrangedBotFolder<T> = Omit<Folder, 'keys' | 'childFolderIds'> & {
  rows: T[]
  children: ArrangedBotFolder<T>[]
}

export function arrangeByFolders<T>(
  rows: readonly T[],
  mirror: BotFolderMirror | undefined,
  keyOf: (row: T) => string | null,
  keptFolderIds?: ReadonlySet<string>
): { loose: T[]; folders: ArrangedBotFolder<T>[] } {
  const loose: T[] = []
  const { byId, byKey, roots } = indexBotFolders(
    (mirror?.folders ?? []).map((folder) => ({ ...folder, keys: botFolderMirrorKeys(folder) }))
  )
  const buckets = new Map<(typeof roots)[number], T[]>()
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
  function collect(folder: (typeof roots)[number]): ArrangedBotFolder<T>[] {
    const { keys, childFolderIds: _childFolderIds, ...appearance } = folder
    const children = keys.flatMap((key) => {
      const id = botFolderId(key)
      const child = id === undefined ? undefined : byId.get(id)
      return child ? collect(child) : []
    })
    const members = buckets.get(folder) ?? []
    return members.length || children.length || keptFolderIds?.has(folder.id)
      ? [{ ...appearance, rows: members, children }]
      : []
  }
  return { loose, folders: roots.flatMap(collect) }
}
