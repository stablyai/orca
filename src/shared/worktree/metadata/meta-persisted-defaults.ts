import type { WorktreeMeta } from '../meta-types'

/** Omit constant defaults on disk and restore them on load to avoid repeated null/false pairs. Older projections already coalesce these fields.
 * Keep per-row minted values such as instanceId and sortOrder persisted. */
export const WORKTREE_META_PERSISTED_DEFAULTS = {
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  linkedBitbucketPR: null,
  linkedAzureDevOpsPR: null,
  linkedGiteaPR: null,
  linkedWorkItem: null,
  linkedTaskSourceContext: null,
  isArchived: false,
  isPinned: false
} as const satisfies Partial<WorktreeMeta>

type DefaultedField = keyof typeof WORKTREE_META_PERSISTED_DEFAULTS

const DEFAULTED_FIELDS = Object.keys(WORKTREE_META_PERSISTED_DEFAULTS) as DefaultedField[]
const DEFAULTED_FIELD_VALUES = new Map<string, unknown>(
  Object.entries(WORKTREE_META_PERSISTED_DEFAULTS)
)

/** Drop default-valued fields, preserving input identity when unchanged. */
export function omitDefaultWorktreeMetaFields(meta: WorktreeMeta): WorktreeMeta {
  let hasDefault = false
  for (let i = 0; i < DEFAULTED_FIELDS.length; i += 1) {
    const field = DEFAULTED_FIELDS[i]
    if (meta[field] === WORKTREE_META_PERSISTED_DEFAULTS[field]) {
      hasDefault = true
      break
    }
  }
  if (!hasDefault) {
    return meta
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WorktreeMeta is a plain persisted record whose own keys are copied without changing property types.
  const source = meta as Record<string, unknown>
  const compacted: Record<string, unknown> = {}
  for (const key in source) {
    const value = source[key]
    if (DEFAULTED_FIELD_VALUES.has(key) && value === DEFAULTED_FIELD_VALUES.get(key)) {
      continue
    }
    compacted[key] = value
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: compacted copies every non-default own property of meta, preserving all remaining WorktreeMeta field types.
  return compacted as WorktreeMeta
}

/** Preserve map identity when no row changes. */
export function omitDefaultWorktreeMetaFieldsInMap<T extends Record<string, WorktreeMeta>>(
  metaById: T
): T {
  let compacted: Record<string, WorktreeMeta> | undefined
  for (const key in metaById) {
    if (!Object.hasOwn(metaById, key)) {
      continue
    }
    const meta = metaById[key]
    const next = omitDefaultWorktreeMetaFields(meta)
    if (next === meta) {
      continue
    }
    compacted ??= { ...metaById }
    compacted[key] = next
  }
  return (compacted as T | undefined) ?? metaById
}

/** Restore in place on load so === null consumers retain the same semantics as before disk compaction. */
export function fillDefaultWorktreeMetaFields(meta: WorktreeMeta): void {
  for (const field of DEFAULTED_FIELDS) {
    if (meta[field] === undefined) {
      ;(meta as Record<string, unknown>)[field] = WORKTREE_META_PERSISTED_DEFAULTS[field]
    }
  }
}
