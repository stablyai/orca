import { PrioritySemaphore } from '../concurrency/priority-semaphore'

export const JIRA_IMAGE_SCHEME = 'orca-jira-image'
export const JIRA_IMAGE_CAPABILITY = 'jira.attachment-images.v1' as const
export const JIRA_IMAGE_MAX_BYTES = 8 * 1024 * 1024
export const JIRA_IMAGE_MAX_REFERENCES = 24
export const JIRA_IMAGE_CHUNK_BYTES = 64 * 1024
export type JiraImageKind = 'attachment' | 'avatar'
type JiraImageBudget = {
  /** PrioritySemaphore rank: lower downloads first. */
  priority: number
  maxPendingReads: number
  /** Wait for a pending-read slot instead of failing when the kind's reads are all in flight. */
  queueWhenFull: boolean
  maxCacheEntries: number
  maxCacheBytes: number
}
// Avatars get their own budget and download after attachments, so they never take attachment capacity.
// A user page (up to 50) mounts at once, so overflow avatars queue and pinned avatars fit a page plus a board.
export const JIRA_IMAGE_BUDGETS: Record<JiraImageKind, JiraImageBudget> = {
  attachment: {
    priority: 0,
    maxPendingReads: 96,
    queueWhenFull: false,
    maxCacheEntries: 96,
    maxCacheBytes: 24 * 1024 * 1024
  },
  avatar: {
    priority: 1,
    maxPendingReads: 24,
    queueWhenFull: true,
    maxCacheEntries: 128,
    maxCacheBytes: 4 * 1024 * 1024
  }
}
export type JiraImageReadSlots = Record<JiraImageKind, PrioritySemaphore>

export function createJiraImageReadSlots(): JiraImageReadSlots {
  return {
    attachment: new PrioritySemaphore(JIRA_IMAGE_BUDGETS.attachment.maxPendingReads),
    avatar: new PrioritySemaphore(JIRA_IMAGE_BUDGETS.avatar.maxPendingReads)
  }
}

/** A free read slot, or null when the kind must queue for one; non-queueing kinds fail when full. */
export function takeFreeJiraImageReadSlot(
  slots: JiraImageReadSlots,
  kind: JiraImageKind
): (() => void) | null {
  const slot = slots[kind].tryAcquire()
  if (!slot && !JIRA_IMAGE_BUDGETS[kind].queueWhenFull) {
    throw new Error('Jira image queue is full.')
  }
  return slot
}
export type JiraMediaFormat = 'reference'

export function jiraImageReference(url: string | undefined): string | null {
  if (!url) {
    return null
  }
  const match =
    /^orca-jira-image:\/\/attachment\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
      url
    )
  return match?.[1] ?? null
}

export function isJiraImageMimeType(value: string): boolean {
  return /^image\/(?:png|apng|jpeg|jpg|gif|webp|bmp|avif|tiff|x-icon|vnd\.microsoft\.icon)$/.test(
    value
  )
}
