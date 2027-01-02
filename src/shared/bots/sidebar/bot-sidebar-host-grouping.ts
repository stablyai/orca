import {
  getExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId,
  type ExecutionHostKind
} from '../../execution-host/execution-host'
import type { ExecutionHostHealth } from '../../execution-host/execution-host-health'
import {
  expandEquivalentExecutionHostIds,
  indexExecutionHostsById,
  pickerExecutionHosts
} from '../../execution-host/managed-orcad-execution-host'
import { getCheckedHostRows } from '../../workspace-view/workspace-host-visibility'
import { botSidebarHostOptions, type HostedEntry } from './bot-sidebar-host-filter'
import type { BotSidebarSortBy } from './bot-sidebar-view'

const BOT_HOST_GROUP_KEY_PREFIX = 'bot-host:'
export const BOT_SHARED_HOST_SECTION_ID = 'shared'

type BotHostSectionId = ExecutionHostId | typeof BOT_SHARED_HOST_SECTION_ID

export function getBotHostGroupKey(sectionId: BotHostSectionId): string {
  return `${BOT_HOST_GROUP_KEY_PREFIX}${sectionId}`
}

export type BotSidebarHostItem = {
  readonly id: ExecutionHostId
  readonly label: string
  readonly detail?: string
  readonly isDefaultLocalLabel?: boolean
  readonly kind: ExecutionHostKind
  readonly health?: ExecutionHostHealth
  readonly aliasHostIds?: readonly ExecutionHostId[]
  readonly mergedIntoHostId?: ExecutionHostId
}

type BotHostFilterPill = {
  readonly id: ExecutionHostId
  readonly label: string
  readonly detail?: string
  readonly isLocal: boolean
  readonly isDefaultLocalLabel?: boolean
  readonly health?: ExecutionHostHealth
  readonly active: boolean
  readonly duplicateLabel: boolean
}

type BotHostFilterBarState = {
  readonly showBar: boolean
  readonly allActive: boolean
  readonly pills: readonly BotHostFilterPill[]
}

export type BotSidebarHostPresentation = {
  readonly hasMultipleHosts: boolean
  readonly showQuickHostFilter: boolean
  readonly multiHostView: boolean
  readonly groupByHost: boolean
  readonly showFlatRowHostBadge: boolean
  readonly suppressRedundantHostBadge: boolean
}

export type BotHostHeaderRow<E> = {
  readonly kind: 'host-header'
  readonly id: string
  readonly collapseKey: string
  readonly sectionId: BotHostSectionId
  readonly host: BotSidebarHostItem | null
  readonly label: string
  readonly isLocal: boolean
  readonly isShared: boolean
  readonly collapsed: boolean
  readonly members: readonly E[]
}

type SharedHostCheck = (hostId: ExecutionHostId) => boolean
const NONE_SHARED: SharedHostCheck = () => false

function entryHostId(entry: HostedEntry): ExecutionHostId {
  return entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
}

function fallbackBotHostItem(
  hostId: ExecutionHostId,
  fallbackLabelOf?: (hostId: ExecutionHostId) => string
): BotSidebarHostItem {
  const isLocal = hostId === LOCAL_EXECUTION_HOST_ID
  return {
    id: hostId,
    label: fallbackLabelOf?.(hostId) ?? getExecutionHostLabel(hostId),
    isDefaultLocalLabel: isLocal,
    kind: isLocal ? 'local' : hostId.startsWith('ssh:') ? 'ssh' : 'runtime',
    health: isLocal ? 'local' : 'disconnected'
  }
}

/** Resolves merged SSH + managed-server aliases to one canonical picker host ID. */
export function resolveCanonicalBotHostId(
  hostId: ExecutionHostId,
  hosts: readonly BotSidebarHostItem[]
): ExecutionHostId {
  return indexExecutionHostsById(hosts).get(hostId)?.id ?? hostId
}

/** Ordered list of own hosts that run at least one bot or group: Local first, then remote hosts. */
export function deriveBotSidebarHostTabs(args: {
  readonly hosts: readonly BotSidebarHostItem[]
  readonly entries: readonly HostedEntry[]
  readonly isShared?: SharedHostCheck
  readonly fallbackLabelOf?: (hostId: ExecutionHostId) => string
}): BotSidebarHostItem[] {
  const isShared = args.isShared ?? NONE_SHARED
  const known = pickerExecutionHosts(botSidebarHostOptions(args.hosts, args.entries, isShared))
  const covered = new Set<ExecutionHostId>()
  for (const host of known) {
    covered.add(host.id)
    for (const aliasId of host.aliasHostIds ?? []) {
      covered.add(aliasId)
    }
  }
  const combined: BotSidebarHostItem[] = [...known]
  for (const entry of args.entries) {
    const hostId = entryHostId(entry)
    if (isShared(hostId) || covered.has(hostId)) {
      continue
    }
    covered.add(hostId)
    combined.push(fallbackBotHostItem(hostId, args.fallbackLabelOf))
  }
  const localIndex = combined.findIndex((host) => host.id === LOCAL_EXECUTION_HOST_ID)
  if (localIndex > 0) {
    const [local] = combined.splice(localIndex, 1)
    combined.unshift(local!)
  }
  return combined
}

/** Falls back to All hosts (null) when a persisted filter names no remaining available host. */
export function resolveEffectiveBotVisibleHostIds(
  visibleHostIds: ExecutionHostId[] | null,
  availableHosts: readonly BotSidebarHostItem[],
  options?: { readonly listsRead?: boolean }
): ExecutionHostId[] | null {
  if (visibleHostIds === null) {
    return null
  }
  const listsRead = options?.listsRead !== false
  if (availableHosts.length === 0) {
    return listsRead ? null : visibleHostIds
  }
  const checked = getCheckedHostRows(availableHosts, visibleHostIds)
  if (checked.length === 0) {
    return listsRead ? null : visibleHostIds
  }
  if (listsRead && availableHosts.length === 1 && checked.length === 1) {
    return null
  }
  return visibleHostIds
}

/** Derives quick host filter pills synchronized with `botsVisibleHostIds`. */
export function buildBotHostFilterPills(
  availableHosts: readonly BotSidebarHostItem[],
  effectiveVisibleHostIds: readonly ExecutionHostId[] | null
): BotHostFilterBarState {
  const showBar =
    availableHosts.length >= 2 || (effectiveVisibleHostIds !== null && availableHosts.length >= 1)
  const checkedIds = new Set(
    (effectiveVisibleHostIds
      ? getCheckedHostRows(availableHosts, effectiveVisibleHostIds)
      : availableHosts
    ).map((host) => host.id)
  )
  const allActive =
    effectiveVisibleHostIds === null ||
    (availableHosts.length > 0 && checkedIds.size === availableHosts.length)
  const labelCounts = new Map<string, number>()
  for (const host of availableHosts) {
    labelCounts.set(host.label, (labelCounts.get(host.label) ?? 0) + 1)
  }
  const pills = availableHosts.map((host) => ({
    id: host.id,
    label: host.label,
    detail: host.detail,
    isLocal: host.id === LOCAL_EXECUTION_HOST_ID,
    isDefaultLocalLabel: host.isDefaultLocalLabel,
    health: host.health,
    active: !allActive && checkedIds.has(host.id),
    duplicateLabel: (labelCounts.get(host.label) ?? 0) > 1
  }))
  return { showBar, allActive, pills }
}

/** Expands a quick filter pill click to the exact `botsVisibleHostIds` store value (null = All). */
export function selectBotHostFilterPill(
  availableHosts: readonly BotSidebarHostItem[],
  allHosts: readonly BotSidebarHostItem[],
  targetHostId: ExecutionHostId | null
): ExecutionHostId[] | null {
  if (targetHostId === null) {
    return null
  }
  const registry = allHosts.length > 0 ? allHosts : availableHosts
  return expandEquivalentExecutionHostIds(registry, [targetHostId])
}

/** Decides grouping, quick filter bar, and subtle row host badge visibility across view modes. */
export function resolveBotSidebarHostPresentation(args: {
  readonly availableHosts: readonly BotSidebarHostItem[]
  readonly effectiveVisibleHostIds: readonly ExecutionHostId[] | null
  readonly sortBy: BotSidebarSortBy
  readonly isSearching: boolean
  readonly isScopedWindow?: boolean
}): BotSidebarHostPresentation {
  if (args.isScopedWindow) {
    return {
      hasMultipleHosts: false,
      showQuickHostFilter: false,
      multiHostView: false,
      groupByHost: false,
      showFlatRowHostBadge: false,
      suppressRedundantHostBadge: false
    }
  }
  const hasMultipleHosts = args.availableHosts.length >= 2
  const showQuickHostFilter =
    hasMultipleHosts || (args.effectiveVisibleHostIds !== null && args.availableHosts.length >= 1)
  if (!hasMultipleHosts) {
    return {
      hasMultipleHosts: false,
      showQuickHostFilter,
      multiHostView: false,
      groupByHost: false,
      showFlatRowHostBadge: false,
      suppressRedundantHostBadge: false
    }
  }
  const checkedCount =
    args.effectiveVisibleHostIds === null
      ? args.availableHosts.length
      : getCheckedHostRows(args.availableHosts, args.effectiveVisibleHostIds).length
  const multiHostView = args.effectiveVisibleHostIds === null || checkedCount >= 2
  if (!multiHostView) {
    return {
      hasMultipleHosts: true,
      showQuickHostFilter: true,
      multiHostView: false,
      groupByHost: false,
      showFlatRowHostBadge: false,
      suppressRedundantHostBadge: true
    }
  }
  const groupByHost = !args.isSearching && (args.sortBy === 'manual' || args.sortBy === 'name')
  return {
    hasMultipleHosts: true,
    showQuickHostFilter: true,
    multiHostView: true,
    groupByHost,
    showFlatRowHostBadge: !groupByHost,
    suppressRedundantHostBadge: groupByHost
  }
}

/** Groups unpinned loose bot/group rows into collapsible canonical-host sections while preserving pinned & folder rows. */
export function arrangeBotHostSections<
  E extends HostedEntry & { readonly id: string },
  F extends { readonly kind: 'folder'; readonly id: string }
>(args: {
  readonly rows: readonly (E | F)[]
  readonly topCount: number
  readonly folderOf: (id: string) => unknown
  readonly hosts: readonly BotSidebarHostItem[]
  readonly collapsedGroups: ReadonlySet<string>
  readonly isShared?: SharedHostCheck
  readonly fallbackLabelOf?: (hostId: ExecutionHostId) => string
  readonly sharedSectionLabel?: string
}): {
  readonly rows: (E | F | BotHostHeaderRow<E>)[]
  readonly visible: E[]
  readonly hostBucketById: Map<string, string>
  readonly hostBucketIndexById: Map<string, number>
  readonly hostSectionById: Map<string, string>
  readonly sectionedIds: string[]
} {
  const isShared = args.isShared ?? NONE_SHARED
  const byHostId = indexExecutionHostsById(args.hosts)
  const topRows = args.rows.slice(0, args.topCount)
  const tailRows = args.rows.slice(args.topCount)
  const folderRows: (E | F)[] = []
  const buckets = new Map<BotHostSectionId, E[]>()
  const hostSectionById = new Map<string, string>()

  for (const row of tailRows) {
    if (row.kind === 'folder' || args.folderOf(row.id) !== undefined) {
      folderRows.push(row)
      continue
    }
    const rawHostId = entryHostId(row)
    const sectionId: BotHostSectionId = isShared(rawHostId)
      ? BOT_SHARED_HOST_SECTION_ID
      : (byHostId.get(rawHostId)?.id ?? rawHostId)
    const list = buckets.get(sectionId) ?? []
    list.push(row)
    buckets.set(sectionId, list)
    hostSectionById.set(row.id, getBotHostGroupKey(sectionId))
  }

  const orderedSectionIds: BotHostSectionId[] = []
  const seen = new Set<BotHostSectionId>()
  const pushSection = (sectionId: BotHostSectionId): void => {
    if (!seen.has(sectionId) && buckets.has(sectionId)) {
      seen.add(sectionId)
      orderedSectionIds.push(sectionId)
    }
  }
  pushSection(LOCAL_EXECUTION_HOST_ID)
  for (const host of pickerExecutionHosts(args.hosts)) {
    pushSection(host.id)
  }
  for (const sectionId of buckets.keys()) {
    if (sectionId !== BOT_SHARED_HOST_SECTION_ID) {
      pushSection(sectionId)
    }
  }
  pushSection(BOT_SHARED_HOST_SECTION_ID)

  const rows: (E | F | BotHostHeaderRow<E>)[] = [...topRows, ...folderRows]
  const visible: E[] = []
  const sectionedIds: string[] = []
  for (const row of rows) {
    if (row.kind !== 'folder' && row.kind !== 'host-header') {
      visible.push(row)
    }
  }
  for (const row of folderRows) {
    if (row.kind !== 'folder') {
      sectionedIds.push(row.id)
    }
  }
  const hostBucketById = new Map<string, string>()
  const hostBucketIndexById = new Map<string, number>()

  for (const sectionId of orderedSectionIds) {
    const members = buckets.get(sectionId)
    if (!members || members.length === 0) {
      continue
    }
    const collapseKey = getBotHostGroupKey(sectionId)
    const collapsed = args.collapsedGroups.has(collapseKey)
    const isSharedSection = sectionId === BOT_SHARED_HOST_SECTION_ID
    const host = isSharedSection
      ? null
      : (byHostId.get(sectionId) ?? fallbackBotHostItem(sectionId, args.fallbackLabelOf))
    const label = isSharedSection
      ? (args.sharedSectionLabel ?? 'Shared')
      : (host?.label ?? sectionId)
    rows.push({
      kind: 'host-header',
      id: collapseKey,
      collapseKey,
      sectionId,
      host,
      label,
      isLocal: sectionId === LOCAL_EXECUTION_HOST_ID,
      isShared: isSharedSection,
      collapsed,
      members
    })
    for (const member of members) {
      sectionedIds.push(member.id)
    }
    if (!collapsed) {
      members.forEach((member, memberIndex) => {
        rows.push(member)
        visible.push(member)
        hostBucketById.set(member.id, collapseKey)
        hostBucketIndexById.set(member.id, memberIndex)
      })
    }
  }

  return { rows, visible, hostBucketById, hostBucketIndexById, hostSectionById, sectionedIds }
}

/**
 * Splices one host bucket's reordered IDs into the full sectioned order (including collapsed
 * host sections) so saving from a non-Manual sort (e.g. Name) preserves every section's order.
 */
export function spliceBotHostBucketOrder(args: {
  readonly bucketOrder: readonly string[]
  readonly fullSectionedOrder: readonly string[]
  readonly bucketKey: string
  readonly hostSectionById: ReadonlyMap<string, string>
}): string[] {
  const { bucketOrder, fullSectionedOrder, bucketKey, hostSectionById } = args
  const included = new Set(bucketOrder)
  const missingFromBucket = fullSectionedOrder.filter(
    (id) => hostSectionById.get(id) === bucketKey && !included.has(id)
  )
  const result: string[] = []
  let inserted = false
  for (const id of fullSectionedOrder) {
    if (hostSectionById.get(id) !== bucketKey) {
      result.push(id)
      continue
    }
    if (!inserted) {
      inserted = true
      result.push(...bucketOrder, ...missingFromBucket)
    }
  }
  if (!inserted) {
    result.push(...bucketOrder)
  }
  return result
}
