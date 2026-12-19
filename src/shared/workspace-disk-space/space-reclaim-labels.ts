// @protected-copy: the reasons a removal confirm shows; a plugin language pack must not reword them.
import type { SpaceReclaimCandidate, SpaceReclaimGroup } from './space-reclaim-types'

/** Desktop's and the phone's translate both fit: key, English fallback, values and plural forms. */
type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string

export const SPACE_RECLAIM_GROUP_ORDER: readonly SpaceReclaimGroup[] = [
  'idle-worktree',
  'orca-cache',
  'unmanaged-worktree',
  'stray-folder',
  'kept-work',
  'big-folder'
]

export function spaceReclaimGroupTitle(group: SpaceReclaimGroup, t: Translate): string {
  switch (group) {
    case 'idle-worktree':
      return t('workspaceSpace.reclaim.group.idle', 'Idle workspaces, clean and pushed')
    case 'orca-cache':
      return t('workspaceSpace.reclaim.group.caches', 'Orca caches')
    case 'unmanaged-worktree':
      return t('workspaceSpace.reclaim.group.unmanaged', 'Git worktrees Orca does not manage')
    case 'stray-folder':
      return t('workspaceSpace.reclaim.group.stray', 'Folders that are no longer worktrees')
    case 'kept-work':
      return t('workspaceSpace.reclaim.group.kept', 'Kept: has uncommitted or unpushed work')
    case 'big-folder':
      return t('workspaceSpace.reclaim.group.big', 'Other big folders (shown only)')
  }
}

export function spaceReclaimReasonText(candidate: SpaceReclaimCandidate, t: Translate): string {
  const days = candidate.idleDays ?? 0
  switch (candidate.reason) {
    case 'clean-pushed-idle':
      return t('workspaceSpace.reclaim.reason.idle', 'Clean, pushed, idle {{count}} days', {
        count: days,
        defaultValue_one: 'Clean, pushed, idle {{count}} day'
      })
    case 'not-managed-clean-pushed':
      return t('workspaceSpace.reclaim.reason.unmanaged', 'Not managed by Orca · clean and pushed')
    case 'not-a-worktree':
      return t('workspaceSpace.reclaim.reason.notWorktree', 'Not a git checkout · not managed')
    case 'broken-worktree':
      return t(
        'workspaceSpace.reclaim.reason.broken',
        'Its git link is gone, so its changes cannot be checked · not managed'
      )
    case 'update-cache':
      return t('workspaceSpace.reclaim.reason.updateCache', 'Downloaded Orca update installers')
    case 'chat-scratch':
      return t(
        'workspaceSpace.reclaim.reason.chatScratch',
        'Chat scratch folders untouched for {{count}} days',
        { count: days, defaultValue_one: 'Chat scratch folders untouched for {{count}} day' }
      )
    case 'big-cache':
      return t(
        'workspaceSpace.reclaim.reason.bigCache',
        'Big cache folder; clear it yourself if unused'
      )
    case 'uncommitted':
      return t('workspaceSpace.reclaim.reason.uncommitted', 'Has uncommitted work')
    case 'unpushed':
      return t('workspaceSpace.reclaim.reason.unpushed', 'Has unpushed commits')
    case 'git-unknown':
      return t(
        'workspaceSpace.reclaim.reason.gitUnknown',
        'Git could not confirm it is clean and pushed'
      )
  }
}

export function spaceReclaimCandidateName(candidate: SpaceReclaimCandidate, t: Translate): string {
  if (candidate.reason === 'update-cache') {
    return t('workspaceSpace.reclaim.name.updates', 'Orca update downloads')
  }
  if (candidate.reason === 'chat-scratch') {
    return t('workspaceSpace.reclaim.name.chatScratch', 'Chat scratch folders')
  }
  return candidate.displayName
}
