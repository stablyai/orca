import type { WorkspaceStatus, WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import { DEFAULT_STATUS_VISUALS, DEFAULT_WORKSPACE_STATUSES } from './workspace-status-defaults'
import {
  isKnownBadPRReorderedDefaultStatusPayload,
  isLegacyDefaultWorkflowStatusPayload
} from './workspace-status-default-migration'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import * as G from '../../validation/settings-object-guards'

const WORKSPACE_STATUS_GROUP_PREFIX = 'workspace-status:'
const MAX_STATUS_LABEL_LENGTH = 32
type WorkspaceStatusNormalizationOptions = {
  migrateDefaultWorkflowStatuses?: boolean
  migrateLegacyDefaultStatusVisuals?: boolean
  onRepair?: () => void
}

export const DEFAULT_WORKSPACE_STATUS_ID: WorkspaceStatus = 'in-progress'
export const DEFAULT_WORKSPACE_STATUS_COLOR_ID = 'neutral'
export const DEFAULT_WORKSPACE_STATUS_ICON_ID = 'circle-dot'
export const WORKSPACE_BOARD_COLUMN_WIDTH_DEFAULT = 308
export const WORKSPACE_BOARD_COLUMN_WIDTH_MIN = 220
export const WORKSPACE_BOARD_COLUMN_WIDTH_MAX = 520
export const WORKSPACE_BOARD_COLUMN_WIDTH_STEP = 20

export const WORKSPACE_STATUS_COLOR_IDS = [
  'neutral',
  'blue',
  'sky',
  'violet',
  'amber',
  'emerald',
  'rose',
  'zinc',
  'conductor-done',
  'conductor-review',
  'conductor-progress'
] as const

export const WORKSPACE_STATUS_ICON_IDS = [
  'circle',
  'circle-dot',
  'circle-progress',
  'circle-dashed',
  'circle-ellipsis',
  'git-pull-request',
  'timer',
  'flag',
  'circle-alert',
  'circle-pause',
  'circle-play',
  'circle-check',
  'ban',
  'conductor-done',
  'conductor-review',
  'conductor-progress'
] as const

export function cloneDefaultWorkspaceStatuses(): WorkspaceStatusDefinition[] {
  return DEFAULT_WORKSPACE_STATUSES.map((status) => ({ ...status }))
}

function sanitizeWorkspaceStatusLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback
  }
  const trimmed = value.trim().replace(/\s+/g, ' ')
  return trimmed ? sliceAtCodeUnitLimit(trimmed, MAX_STATUS_LABEL_LENGTH) : fallback
}

function slugWorkspaceStatusLabel(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'status'
}

function sanitizeWorkspaceStatusId(value: unknown, fallbackLabel: string): WorkspaceStatus {
  if (typeof value !== 'string') {
    return slugWorkspaceStatusLabel(fallbackLabel)
  }
  const trimmed = value.trim().toLowerCase()
  if (!trimmed) {
    return slugWorkspaceStatusLabel(fallbackLabel)
  }
  return trimmed.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'status'
}

function sanitizeWorkspaceStatusColor(
  value: unknown,
  statusId: string,
  label: string,
  index: number,
  options: WorkspaceStatusNormalizationOptions
): string {
  if (
    options.migrateLegacyDefaultStatusVisuals === true &&
    ((statusId === 'in-progress' && label === 'In progress' && value === 'blue') ||
      (statusId === 'in-review' && label === 'In review' && value === 'violet') ||
      (statusId === 'completed' &&
        (label === 'Completed' || label === 'Done') &&
        value === 'emerald')) &&
    DEFAULT_STATUS_VISUALS[statusId]
  ) {
    return DEFAULT_STATUS_VISUALS[statusId]?.color ?? DEFAULT_WORKSPACE_STATUS_COLOR_ID
  }
  if (typeof value === 'string' && WORKSPACE_STATUS_COLOR_IDS.some((id) => id === value)) {
    return value
  }
  const defaultVisual = DEFAULT_STATUS_VISUALS[statusId]
  if (defaultVisual) {
    return defaultVisual.color
  }
  return WORKSPACE_STATUS_COLOR_IDS[index % WORKSPACE_STATUS_COLOR_IDS.length]
}

function sanitizeWorkspaceStatusIcon(
  value: unknown,
  statusId: string,
  label: string,
  options: WorkspaceStatusNormalizationOptions
): string {
  if (
    options.migrateLegacyDefaultStatusVisuals === true &&
    ((statusId === 'in-progress' &&
      label === 'In progress' &&
      (value === 'circle-dot' || value === 'circle-progress')) ||
      (statusId === 'in-review' && label === 'In review' && value === 'git-pull-request') ||
      (statusId === 'completed' &&
        (label === 'Completed' || label === 'Done') &&
        value === 'circle-check')) &&
    DEFAULT_STATUS_VISUALS[statusId]
  ) {
    return DEFAULT_STATUS_VISUALS[statusId]?.icon ?? DEFAULT_WORKSPACE_STATUS_ICON_ID
  }
  if (typeof value === 'string' && WORKSPACE_STATUS_ICON_IDS.some((id) => id === value)) {
    return value
  }
  return DEFAULT_STATUS_VISUALS[statusId]?.icon ?? DEFAULT_WORKSPACE_STATUS_ICON_ID
}

export function makeWorkspaceStatusId(
  label: string,
  existingStatuses: readonly WorkspaceStatusDefinition[]
): WorkspaceStatus {
  const base = slugWorkspaceStatusLabel(label)
  const existingIds = new Set(existingStatuses.map((status) => status.id))
  if (!existingIds.has(base)) {
    return base
  }
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base}-${index}`
    if (!existingIds.has(candidate)) {
      return candidate
    }
  }
  return `status-${Date.now().toString(36)}`
}

function normalizeWorkspaceStatusesInternal(
  value: unknown,
  options: WorkspaceStatusNormalizationOptions
): WorkspaceStatusDefinition[] {
  const repair = options.onRepair
  if (!Array.isArray(value)) {
    if (value !== undefined) {
      repair?.()
    }
    return cloneDefaultWorkspaceStatuses()
  }

  const statuses: WorkspaceStatusDefinition[] = []
  const usedIds = new Set<string>()
  for (let i = 0; i < value.length; i += 1) {
    const raw: unknown = Object.hasOwn(value, i) ? value[i] : undefined
    if (!G.isActualPlainObject(raw)) {
      repair?.()
      continue
    }
    if (
      typeof raw.id !== 'string' ||
      !raw.id ||
      typeof raw.label !== 'string' ||
      (raw.color !== undefined && typeof raw.color !== 'string') ||
      (raw.icon !== undefined && typeof raw.icon !== 'string')
    ) {
      repair?.()
    }
    const fallbackLabel = `Status ${statuses.length + 1}`
    const label = sanitizeWorkspaceStatusLabel(raw.label, fallbackLabel)
    let id = sanitizeWorkspaceStatusId(raw.id, label)
    if (usedIds.has(id)) {
      id = makeWorkspaceStatusId(label, statuses)
    }
    usedIds.add(id)
    const status: WorkspaceStatusDefinition = {
      id,
      label,
      color: sanitizeWorkspaceStatusColor(raw.color, id, label, statuses.length, options),
      icon: sanitizeWorkspaceStatusIcon(raw.icon, id, label, options)
    }
    for (const [k, v] of Object.entries(raw)) {
      if (k !== 'id' && k !== 'label' && k !== 'color' && k !== 'icon') {
        const cleaned = G.isReservedPrototypeKey(k) ? G.DROP_RESERVED : G.stripReservedDeep(v)
        if (cleaned !== v) {
          repair?.()
        }
        if (cleaned !== G.DROP_RESERVED) {
          Reflect.set(status, k, cleaned)
        }
      }
    }
    statuses.push(status)
  }

  if (statuses.length === 0) {
    return cloneDefaultWorkspaceStatuses()
  }

  return statuses
}

export function normalizeWorkspaceStatuses(value: unknown): WorkspaceStatusDefinition[] {
  return normalizeWorkspaceStatusesInternal(value, {})
}

export function normalizePersistedWorkspaceStatuses(
  value: unknown,
  options: {
    migrateDefaultWorkflowStatuses?: boolean
    repairReorderedDefaultStatuses?: boolean
    migrateLegacyDefaultStatusVisuals?: boolean
    onRepair?: () => void
  } = {}
): WorkspaceStatusDefinition[] {
  if (
    options.migrateDefaultWorkflowStatuses === true &&
    isLegacyDefaultWorkflowStatusPayload(value)
  ) {
    return cloneDefaultWorkspaceStatuses()
  }
  // Repair only the raw known reversed default payload once; normalized values cannot distinguish it from a user reorder.
  if (
    options.repairReorderedDefaultStatuses === true &&
    isKnownBadPRReorderedDefaultStatusPayload(value)
  ) {
    return cloneDefaultWorkspaceStatuses()
  }
  return normalizeWorkspaceStatusesInternal(value, options)
}

export function clampWorkspaceBoardOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 1
  }
  return Math.min(1, Math.max(0.2, Math.round(value * 100) / 100))
}

export function clampWorkspaceBoardColumnWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return WORKSPACE_BOARD_COLUMN_WIDTH_DEFAULT
  }
  return Math.min(
    WORKSPACE_BOARD_COLUMN_WIDTH_MAX,
    Math.max(WORKSPACE_BOARD_COLUMN_WIDTH_MIN, Math.round(value))
  )
}

export function isWorkspaceStatusId(
  value: string,
  statuses: readonly WorkspaceStatusDefinition[]
): value is WorkspaceStatus {
  return statuses.some((status) => status.id === value)
}

export function getDefaultWorkspaceStatusId(
  statuses: readonly WorkspaceStatusDefinition[]
): WorkspaceStatus {
  return statuses.some((status) => status.id === DEFAULT_WORKSPACE_STATUS_ID)
    ? DEFAULT_WORKSPACE_STATUS_ID
    : (statuses[0]?.id ?? DEFAULT_WORKSPACE_STATUS_ID)
}

/** The statuses to group by: a payload with none (a partially hydrated store) keeps the defaults. */
export function withDefaultWorkspaceStatuses(
  statuses: readonly WorkspaceStatusDefinition[]
): readonly WorkspaceStatusDefinition[] {
  return statuses.length > 0 ? statuses : DEFAULT_WORKSPACE_STATUSES
}

/** Local columns first, then paired hosts' columns the local list lacks; an id clash keeps the local column. */
export function mergeHostWorkspaceStatuses(
  local: readonly WorkspaceStatusDefinition[],
  hosts: readonly (readonly WorkspaceStatusDefinition[])[]
): readonly WorkspaceStatusDefinition[] {
  const seen = new Set(local.map((status) => status.id))
  const extra: WorkspaceStatusDefinition[] = []
  for (const status of hosts.flat()) {
    if (!seen.has(status.id)) {
      seen.add(status.id)
      extra.push(status)
    }
  }
  return extra.length > 0 ? [...local, ...extra] : local
}

export function getWorkspaceStatus(
  worktree: Pick<Worktree, 'workspaceStatus'>,
  statuses: readonly WorkspaceStatusDefinition[]
): WorkspaceStatus {
  return worktree.workspaceStatus && isWorkspaceStatusId(worktree.workspaceStatus, statuses)
    ? worktree.workspaceStatus
    : getDefaultWorkspaceStatusId(statuses)
}

export function getWorkspaceStatusGroupKey(status: WorkspaceStatus): string {
  return `${WORKSPACE_STATUS_GROUP_PREFIX}${encodeURIComponent(status)}`
}

export function getWorkspaceStatusFromGroupKey(
  groupKey: string,
  statuses: readonly WorkspaceStatusDefinition[]
): WorkspaceStatus | null {
  if (!groupKey.startsWith(WORKSPACE_STATUS_GROUP_PREFIX)) {
    return null
  }
  try {
    const status = decodeURIComponent(groupKey.slice(WORKSPACE_STATUS_GROUP_PREFIX.length))
    return isWorkspaceStatusId(status, statuses) ? status : null
  } catch {
    return null
  }
}
