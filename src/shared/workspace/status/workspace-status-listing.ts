import type { WorkspaceStatusDefinition } from '../../worktree/types'
import { normalizeWorkspaceStatuses, withDefaultWorkspaceStatuses } from './workspace-statuses'

export type WorkspaceStatusListing = {
  id: string
  label: string
  color?: string
  icon?: string
  /** Column position on the board, left to right, from 0. */
  order: number
}

export function readBoardStatuses(rawStatuses: unknown): readonly WorkspaceStatusDefinition[] {
  return withDefaultWorkspaceStatuses(normalizeWorkspaceStatuses(rawStatuses))
}

export function listWorkspaceStatuses(rawStatuses: unknown): WorkspaceStatusListing[] {
  return readBoardStatuses(rawStatuses).map((status, order) => ({ ...status, order }))
}

/** Statuses for labelling rows; a failed columns read leaves rows unlabelled rather than failing the listing. */
export function readBoardStatusesForLabels(
  readStatuses: () => unknown
): readonly WorkspaceStatusDefinition[] {
  try {
    return readBoardStatuses(readStatuses())
  } catch {
    return []
  }
}

/** Adds the board label of the row's status id; an id with no column gets no label. */
export function withWorkspaceStatusLabel<T extends { workspaceStatus?: string }>(
  row: T,
  statuses: readonly WorkspaceStatusDefinition[]
): T & { workspaceStatusLabel?: string } {
  const label = statuses.find((status) => status.id === row.workspaceStatus)?.label
  return label === undefined ? row : { ...row, workspaceStatusLabel: label }
}
