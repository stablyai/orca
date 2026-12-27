import type { NativeChatPickerItem } from './native-chat-picker-items'
import {
  compareNativeChatPickerUses,
  nativeChatPickerUseKey,
  nativeChatPickerUseTarget,
  type NativeChatPickerUse
} from './native-chat-picker-uses'

/** What an open menu ranks its Top section with; fixed until the menu closes. */
export type NativeChatPickerMostUsed = {
  uses: readonly NativeChatPickerUse[]
  now: number
  limit: number
  workspaceId: string | null
  /** False for a listed row that would only explain itself here. */
  canUse?: (item: NativeChatPickerItem) => boolean
}

/** Moves the most used rows to the front. `allRows` is `rows` before its caps, so a used row past them still shows. */
export function withNativeChatPickerTopSection(
  allRows: readonly NativeChatPickerItem[],
  rows: readonly NativeChatPickerItem[],
  mostUsed: NativeChatPickerMostUsed,
  /** Where skills have their own `$`, a command and a skill with one name are always two things. */
  skillPrefix: '/' | '$' = '/'
): { items: NativeChatPickerItem[]; topCount: number } {
  const top = mostUsedRows(allRows, mostUsed, skillPrefix)
  const topIds = new Set(top.map((item) => item.id))
  return {
    items: [...top, ...rows.filter((item) => !topIds.has(item.id))],
    topCount: top.length
  }
}

function mostUsedRows(
  allRows: readonly NativeChatPickerItem[],
  { uses, now, limit, workspaceId, canUse }: NativeChatPickerMostUsed,
  skillPrefix: '/' | '$'
): NativeChatPickerItem[] {
  if (limit <= 0 || uses.length === 0) {
    return []
  }
  const useByKey = new Map(uses.map((use) => [use.key, use]))
  const keyed = allRows
    .filter(
      (item) => !(item.kind === 'skill' && item.unavailableReason) && canUse?.(item) !== false
    )
    .map((item) => {
      const target = nativeChatPickerUseTarget(item, workspaceId)
      return { item, target, key: nativeChatPickerUseKey(target) }
    })
  const claimed = new Set<string>()
  const claim = (key: string): NativeChatPickerUse | undefined => {
    const use = claimed.has(key) ? undefined : useByKey.get(key)
    if (use) {
      claimed.add(key)
    }
    return use
  }
  const exact = keyed.map(({ key }) => claim(key))
  return keyed
    .flatMap(({ item, target }, index) => {
      // A skill can be reported as a command until it is classified, but never a known project skill.
      const use =
        exact[index] ??
        (skillPrefix === '$' || target.projectId || target.path
          ? undefined
          : claim(
              nativeChatPickerUseKey({
                kind: target.kind === 'command' ? 'skill' : 'command',
                name: target.name
              })
            ))
      return use ? [{ item, use }] : []
    })
    .sort((a, b) => compareNativeChatPickerUses(a.use, b.use, now))
    .slice(0, limit)
    .map(({ item }) => item)
}
