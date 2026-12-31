import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import { UNGROUPED_PROJECT_GROUP_KEY } from '../../project/groups/project-groups'

const PROJECT_GROUP_KEY_PREFIX = 'project-group:'

export function getProjectGroupHeaderKey(groupId: string | null): string {
  return groupId ? `${PROJECT_GROUP_KEY_PREFIX}${groupId}` : UNGROUPED_PROJECT_GROUP_KEY
}

export function isProjectGroupHeaderKey(key: string): boolean {
  return key.startsWith(PROJECT_GROUP_KEY_PREFIX)
}

export const PINNED_GROUP_KEY = 'pinned'

export const BOTS_GROUP_KEY = 'bots'

/** The standalone (non-project) Chats section in the main sidebar. */
export const STANDALONE_CHATS_GROUP_KEY = 'standalone-chats-section'

/** The whole Projects section, foldable while the Bots section sits above it. */
export const PROJECTS_SECTION_GROUP_KEY = 'projects-section'

/** Repo, project, and project-group headers; never status, PR, pinned, lineage, or host sections. */
export function isProjectSectionGroupKey(key: string): boolean {
  return /^(?:repo|project):/.test(key) || isProjectGroupHeaderKey(key)
}

export function isPinnedSectionGroupKey(key: string): boolean {
  return /^pinned(?:$|:host:)/.test(key)
}

export function isProjectOrPinnedSectionGroupKey(key: string): boolean {
  return isPinnedSectionGroupKey(key) || isProjectSectionGroupKey(key)
}

export const ALL_GROUP_KEY = 'all'

export const OTHER_WINDOWS_GROUP_KEY = 'other-windows'

/** Headings that hold a window's whole list. */
export function isWholeListGroupKey(key: string): boolean {
  return [
    BOTS_GROUP_KEY,
    STANDALONE_CHATS_GROUP_KEY,
    PROJECTS_SECTION_GROUP_KEY,
    ALL_GROUP_KEY
  ].includes(key)
}

export const LINEAGE_GROUP_PREFIX = 'lineage:'

export function getLineageGroupKey(worktreeId: string): string {
  return `${LINEAGE_GROUP_PREFIX}${worktreeId}`
}

export function getWorktreeLineageGroupKey(worktree: Pick<Worktree, 'id' | 'hostId'>): string {
  return getLineageGroupKey(worktree.hostId ? getWorktreeHostIdentity(worktree) : worktree.id)
}
