import { getWorkspaceReferenceIdentity } from './workspace-reference-identity'
import {
  WORKSPACE_ATTACHMENT_NUMBER_SLOTS,
  WORKSPACE_ATTACHMENT_LEGACY_FIELDS,
  pickWorkspaceAttachmentFields,
  legacyWorkspaceAttachments,
  type WorkspaceAttachmentMetadata
} from './workspace-attachment-legacy'
import { removeSelectedWorkspaceAttachments } from './workspace-attachment-removal'
import type { WorktreeMeta } from '../worktree/meta-types'
import type { WorkspaceAttachment } from '../worktree/types'
import {
  mergeWorkspaceAttachmentMutation,
  type WorkspaceAttachmentMutation
} from './workspace-attachment-mutation'
import {
  normalizeWorkspaceAttachments,
  toWorkspaceLinkedItem,
  matchesWorkspaceAttachmentIdentity
} from './workspace-attachment-normalization'

export function matchesLegacyWorkspaceAttachment(
  item: WorkspaceAttachment,
  legacy: WorkspaceAttachment
): boolean {
  return (
    getWorkspaceReferenceIdentity(item) === getWorkspaceReferenceIdentity(legacy) ||
    matchesWorkspaceAttachmentIdentity(item, legacy)
  )
}

/** How each numbered reference reads; the desktop passes its translated wording. */
export type WorkspaceAttachmentLabelFormats = {
  pr: (number: number) => string
  mr: (number: number) => string
  issue: (number: number) => string
}

const ENGLISH_ATTACHMENT_LABELS: WorkspaceAttachmentLabelFormats = {
  pr: (number) => `PR #${number}`,
  mr: (number) => `MR !${number}`,
  issue: (number) => `Issue #${number}`
}

/** Use provider-native Linear/Jira keys; other references use PR #12-style labels. */
export function workspaceAttachmentReferenceLabel(
  item: Pick<
    WorkspaceAttachment,
    'provider' | 'type' | 'number' | 'identifier' | 'linearIdentifier' | 'jiraIdentifier'
  >,
  formats: WorkspaceAttachmentLabelFormats = ENGLISH_ATTACHMENT_LABELS
): string {
  if (item.provider === 'linear' || item.provider === 'jira') {
    return item.identifier ?? item.linearIdentifier ?? item.jiraIdentifier ?? `#${item.number}`
  }
  return formats[item.type](item.number)
}

const EMPTY_WORKSPACE_ATTACHMENTS: readonly WorkspaceAttachment[] = Object.freeze([])

export function hasWorkspaceAttachments(
  meta: WorkspaceAttachmentMetadata | null | undefined
): boolean {
  if (!meta) {
    return false
  }
  if (Array.isArray(meta.linkedItems) && meta.linkedItems.length > 0) {
    return true
  }
  if (meta.linkedWorkItem) {
    return true
  }
  for (let i = 0; i < WORKSPACE_ATTACHMENT_NUMBER_SLOTS.length; i += 1) {
    const number = meta[WORKSPACE_ATTACHMENT_NUMBER_SLOTS[i][0]]
    if (typeof number === 'number' && Number.isSafeInteger(number) && number > 0) {
      return true
    }
  }
  return Boolean(meta.linkedLinearIssue?.trim())
}

export function getReadonlyWorkspaceAttachments(
  meta: WorkspaceAttachmentMetadata | null | undefined
): readonly WorkspaceAttachment[] {
  if (!hasWorkspaceAttachments(meta)) {
    return EMPTY_WORKSPACE_ATTACHMENTS
  }
  return getWorkspaceAttachments(meta)
}

export function getWorkspaceAttachments(
  meta: WorkspaceAttachmentMetadata | null | undefined
): WorkspaceAttachment[] {
  if (!meta) {
    return []
  }
  const hasLinkedItems = Array.isArray(meta.linkedItems) && meta.linkedItems.length > 0
  const legacyItems = legacyWorkspaceAttachments(meta)
  if (!hasLinkedItems) {
    return legacyItems
  }
  const items = normalizeWorkspaceAttachments(meta.linkedItems)
  for (let i = 0; i < legacyItems.length; i += 1) {
    const legacy = legacyItems[i]
    if (!items.some((item) => matchesLegacyWorkspaceAttachment(item, legacy))) {
      items.push(legacy)
    }
  }
  return items
}

function synchronizeSelection(
  existing: WorkspaceAttachmentMetadata | undefined,
  meta: WorkspaceAttachmentMetadata,
  items: WorkspaceAttachment[],
  updates: WorkspaceAttachmentMetadata
): WorkspaceAttachmentMetadata {
  const result: WorkspaceAttachmentMetadata = { linkedItems: items }
  const reviews = items.filter((item) => item.type !== 'issue')
  const previousItems = getWorkspaceAttachments(existing)
  const selectionCleared = WORKSPACE_ATTACHMENT_NUMBER_SLOTS.filter(
    ([, , type]) => type !== 'issue'
  ).every(([slot]) => updates[slot] === null)
  const selectedReview = selectionCleared
    ? undefined
    : (reviews.find((item) =>
        WORKSPACE_ATTACHMENT_NUMBER_SLOTS.some(
          ([slot, provider, type]) =>
            type !== 'issue' &&
            item.provider === provider &&
            item.type === type &&
            updates[slot] === item.number
        )
      ) ??
      reviews.find((item) =>
        WORKSPACE_ATTACHMENT_NUMBER_SLOTS.some(
          ([slot, provider, type]) =>
            type !== 'issue' &&
            item.provider === provider &&
            item.type === type &&
            meta[slot] === item.number
        )
      ) ??
      // A review attached earlier may belong to a branch the user left, so only a new one is picked.
      reviews.find(
        (item) =>
          !previousItems.some(
            (previous) =>
              matchesLegacyWorkspaceAttachment(item, previous) ||
              matchesWorkspaceAttachmentIdentity(previous, item)
          )
      ))
  for (const [slot, provider, type] of WORKSPACE_ATTACHMENT_NUMBER_SLOTS) {
    const selected =
      type !== 'issue'
        ? selectedReview
        : (items.find(
            (item) => item.provider === provider && item.type === type && item.number === meta[slot]
          ) ?? items.find((item) => item.provider === provider && item.type === type))
    result[slot] =
      selected?.provider === provider && selected.type === type ? selected.number : null
  }
  const linear =
    items.find(
      (item) =>
        item.provider === 'linear' &&
        (item.identifier ?? item.linearIdentifier) === meta.linkedLinearIssue
    ) ?? items.find((item) => item.provider === 'linear')
  result.linkedLinearIssue = linear?.identifier ?? linear?.linearIdentifier ?? null
  result.linkedLinearIssueWorkspaceId = linear?.linearWorkspaceId ?? null
  result.linkedLinearIssueOrganizationUrlKey = linear?.linearOrganizationUrlKey ?? null
  const previous = legacyWorkspaceAttachments({
    linkedWorkItem: meta.linkedWorkItem,
    linkedTaskSourceContext: meta.linkedTaskSourceContext
  })[0]
  const rich =
    (previous && items.find((item) => matchesWorkspaceAttachmentIdentity(item, previous))) ??
    items.find((item) => item.type === 'issue' && toWorkspaceLinkedItem(item))
  result.linkedWorkItem = toWorkspaceLinkedItem(rich)
  result.linkedTaskSourceContext = rich?.taskSourceContext ?? null
  return result
}

/** A saved target goes with its review, or Push would still follow the removed one. */
function deselectsReview(
  existing: WorkspaceAttachmentMetadata | undefined,
  next: WorkspaceAttachmentMetadata
): boolean {
  return WORKSPACE_ATTACHMENT_NUMBER_SLOTS.some(
    ([slot, , type]) =>
      type !== 'issue' &&
      existing?.[slot] != null &&
      next[slot] !== undefined &&
      next[slot] !== existing[slot]
  )
}

export function normalizeWorkspaceAttachmentUpdate(
  existing: WorkspaceAttachmentMetadata | undefined,
  mutation: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
): Partial<WorktreeMeta> {
  const { linkedItemsBase, linkedItemsSelectionChanged, ...updates } = mutation
  const reviewSlots = WORKSPACE_ATTACHMENT_NUMBER_SLOTS.filter(([, , type]) => type !== 'issue')
  const preserveSelection =
    linkedItemsBase !== undefined &&
    updates.linkedItems !== undefined &&
    linkedItemsSelectionChanged === false
  const requested = preserveSelection
    ? Object.fromEntries(
        Object.entries(updates).filter(([key]) => !reviewSlots.some(([slot]) => slot === key))
      )
    : updates
  if (
    !Object.entries(requested).some(
      ([key, value]) => key.startsWith('linked') && value !== undefined
    )
  ) {
    return 'linkedItemsBase' in mutation || 'linkedItemsSelectionChanged' in mutation
      ? requested
      : mutation
  }
  const merged = {
    ...existing,
    ...Object.fromEntries(Object.entries(requested).filter(([, value]) => value !== undefined))
  }
  if (updates.linkedItems !== undefined) {
    const items =
      linkedItemsBase === undefined
        ? normalizeWorkspaceAttachments(updates.linkedItems)
        : mergeWorkspaceAttachmentMutation(
            linkedItemsBase,
            getWorkspaceAttachments(existing),
            updates.linkedItems
          )
    const normalized = {
      ...requested,
      ...synchronizeSelection(existing, merged, items, requested)
    }
    const deselected = deselectsReview(existing, normalized)
    if (!Object.hasOwn(updates, 'pushTarget')) {
      if (deselected) {
        normalized.pushTarget = undefined
      }
    } else if (
      preserveSelection &&
      reviewSlots.some(([slot]) => (normalized[slot] ?? null) !== (updates[slot] ?? null))
    ) {
      normalized.pushTarget = deselected ? undefined : existing?.pushTarget
    }
    return normalized
  }
  let items = getWorkspaceAttachments(existing)
  const selectedTask = legacyWorkspaceAttachments({
    linkedWorkItem: existing?.linkedWorkItem,
    linkedTaskSourceContext: existing?.linkedTaskSourceContext
  })[0]
  const selectionCleared = reviewSlots.every(([slot]) => requested[slot] === null)
  for (const fields of WORKSPACE_ATTACHMENT_LEGACY_FIELDS) {
    // Clearing the active review must not delete the workspace's review history.
    if (selectionCleared && reviewSlots.some(([slot]) => slot === fields[0])) {
      continue
    }
    if (updates[fields[0]] === null) {
      items = removeSelectedWorkspaceAttachments(
        items,
        legacyWorkspaceAttachments(pickWorkspaceAttachmentFields(existing, fields)),
        selectedTask
      )
    }
  }
  // Do not resurrect a removed rich item through its other compatibility slot.
  const additions = legacyWorkspaceAttachments({
    ...updates,
    ...(updates.linkedWorkItem !== undefined
      ? { linkedTaskSourceContext: merged.linkedTaskSourceContext }
      : {}),
    ...(updates.linkedLinearIssue !== undefined
      ? {
          linkedLinearIssueWorkspaceId: merged.linkedLinearIssueWorkspaceId,
          linkedLinearIssueOrganizationUrlKey: merged.linkedLinearIssueOrganizationUrlKey
        }
      : {})
  })
  for (const item of additions) {
    const index = items.findIndex((candidate) =>
      matchesWorkspaceAttachmentIdentity(candidate, item)
    )
    if (index === -1) {
      items.push(item)
    } else {
      items[index] = { ...items[index], ...item }
    }
  }
  const result: WorkspaceAttachmentMetadata = {
    ...updates,
    linkedItems: normalizeWorkspaceAttachments(items)
  }
  const selectedReviewSlot = WORKSPACE_ATTACHMENT_NUMBER_SLOTS.find(
    ([slot, , type]) => type !== 'issue' && typeof updates[slot] === 'number'
  )?.[0]
  if (selectedReviewSlot) {
    for (const [slot, , type] of WORKSPACE_ATTACHMENT_NUMBER_SLOTS) {
      if (type !== 'issue' && slot !== selectedReviewSlot) {
        result[slot] = null
      }
    }
  }
  for (const fields of WORKSPACE_ATTACHMENT_LEGACY_FIELDS) {
    if (updates[fields[0]] !== undefined) {
      continue
    }
    const previous = legacyWorkspaceAttachments(pickWorkspaceAttachmentFields(existing, fields))[0]
    if (previous && !items.some((item) => matchesWorkspaceAttachmentIdentity(item, previous))) {
      Object.assign(result, Object.fromEntries(fields.map((field) => [field, null])))
    }
  }
  // A branch switch clears every slot at once, and keeps a target saved after the switch.
  if (
    !selectionCleared &&
    !Object.hasOwn(updates, 'pushTarget') &&
    deselectsReview(existing, result)
  ) {
    result.pushTarget = undefined
  }
  return result
}
