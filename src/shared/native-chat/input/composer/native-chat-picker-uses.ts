import {
  isPathInWorkspace,
  projectIdOfWorkspaceSkill,
  skillPathInWorkspace
} from '../../../workspace/identity/workspace-skill-identity'
import type { NativeChatPickerItem } from './native-chat-picker-items'

/** One command or skill the person used from chat, counted on their computer. */
export type NativeChatPickerUse = { key: string; count: number; lastUsedAt: number }

/** What a use is counted under: a project skill per project, anything else by kind and name. */
export type NativeChatPickerUseTarget = {
  kind: NativeChatPickerItem['kind']
  name: string
  projectId?: string
  /** Set only when the menu lists several skills with this name. */
  path?: string
}

/** `limit` is the rows the `/` menu's Top section shows; 0 when it is off. */
export type NativeChatPickerUses = { limit: number; uses: NativeChatPickerUse[] }

export const MAX_NATIVE_CHAT_PICKER_USES = 200
const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000
const MIN_FRESHNESS = 0.1

export function nativeChatPickerUseTarget(
  item: NativeChatPickerItem,
  workspaceId: string | null
): NativeChatPickerUseTarget {
  if (item.kind === 'command') {
    return { kind: 'command', name: item.name }
  }
  const projectId = projectIdOf(item, workspaceId)
  return {
    kind: 'skill',
    name: item.name,
    ...(projectId ? { projectId } : {}),
    ...(item.location && item.path ? { path: skillPathInWorkspace(item.path, workspaceId) } : {})
  }
}

function projectIdOf(
  item: Extract<NativeChatPickerItem, { kind: 'skill' }>,
  workspaceId: string | null
): string | null {
  if (!workspaceId) {
    return null
  }
  const source = item.sources[0]
  // Unscanned, as over SSH: the path the session reported still tells a project's own skill.
  if (!source && item.path && isPathInWorkspace(item.path, workspaceId)) {
    return projectIdOfWorkspaceSkill(workspaceId, item.path)
  }
  if (source?.sourceKind !== 'repo') {
    return null
  }
  return projectIdOfWorkspaceSkill(workspaceId, source.skillFilePath)
}

export function nativeChatPickerUseKey(target: NativeChatPickerUseTarget): string {
  return [
    `${target.kind}:${target.name}`,
    ...(target.projectId ? [`project:${target.projectId}`] : []),
    ...(target.path ? [`path:${target.path}`] : [])
  ].join('\n')
}

/** Reads any saved value; damaged entries are dropped. */
export function normalizeNativeChatPickerUses(value: unknown): NativeChatPickerUse[] {
  if (!Array.isArray(value)) {
    return []
  }
  const byKey = new Map<string, NativeChatPickerUse>()
  for (const entry of value) {
    const use = readUse(entry)
    if (use && !byKey.has(use.key)) {
      byKey.set(use.key, use)
      if (byKey.size === MAX_NATIVE_CHAT_PICKER_USES) {
        break
      }
    }
  }
  return [...byKey.values()]
}

function readUse(entry: unknown): NativeChatPickerUse | null {
  if (typeof entry !== 'object' || entry === null) {
    return null
  }
  const key = 'key' in entry ? entry.key : undefined
  const count = 'count' in entry ? entry.count : undefined
  const lastUsedAt = 'lastUsedAt' in entry ? entry.lastUsedAt : undefined
  return typeof key === 'string' &&
    /^(?:command|skill):\S/.test(key) &&
    typeof count === 'number' &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    typeof lastUsedAt === 'number' &&
    Number.isFinite(lastUsedAt)
    ? { key, count, lastUsedAt }
    : null
}

export function recordNativeChatPickerUse(
  saved: unknown,
  key: string,
  now: number
): NativeChatPickerUse[] {
  // A clock that ran ahead must not keep a use fresh until that date passes.
  const uses = normalizeNativeChatPickerUses(saved).map((use) =>
    use.lastUsedAt > now ? { ...use, lastUsedAt: now } : use
  )
  const count = Math.min(
    (uses.find((use) => use.key === key)?.count ?? 0) + 1,
    Number.MAX_SAFE_INTEGER
  )
  const others = uses
    .filter((use) => use.key !== key)
    .sort((a, b) => compareNativeChatPickerUses(a, b, now))
  return [{ key, count, lastUsedAt: now }, ...others.slice(0, MAX_NATIVE_CHAT_PICKER_USES - 1)]
}

/** Most used first; a use counts half after each week, but never below a tenth. */
export function compareNativeChatPickerUses(
  a: NativeChatPickerUse,
  b: NativeChatPickerUse,
  now: number
): number {
  return score(b, now) - score(a, now) || b.lastUsedAt - a.lastUsedAt
}

function score(use: NativeChatPickerUse, now: number): number {
  const age = Math.max(0, now - use.lastUsedAt)
  return use.count * Math.max(0.5 ** (age / HALF_LIFE_MS), MIN_FRESHNESS)
}
