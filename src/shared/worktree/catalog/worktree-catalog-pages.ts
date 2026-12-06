import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** A host that reads `worktree.ps` snapshots in byte-bounded pages of one frozen catalog. */
export const WORKTREE_PS_PAGES_RUNTIME_CAPABILITY = 'worktree.ps.pages.v1' as const

/** A paged start enumerates this many rows; more are reported as truncated, never silently cut. */
export const WORKTREE_PS_PAGED_LIMIT = 50_000
export const WORKTREE_PS_PAGE_MIN_BYTES = 64 * 1024
export const WORKTREE_PS_PAGE_MAX_BYTES = 2 * 1024 * 1024
export const WORKTREE_PS_PAGE_MAX_ERROR_BYTES = 2048
/** A page client's ids serialize to at most this many bytes, so replays of an interval always fit. */
export const WORKTREE_PS_PAGE_MAX_REQUEST_ID_BYTES = 128
export const WORKTREE_PS_PAGE_READERS = ['host-list', 'home'] as const
export type WorktreePsPageReader = (typeof WORKTREE_PS_PAGE_READERS)[number]

export const WORKTREE_PS_PAGE_CURSOR_PATTERN = /^pc_[A-Za-z0-9_-]{43}$/

export const WorktreePsPageStart = lazyZodSchema(() =>
  z.strictObject({
    reader: z.enum(WORKTREE_PS_PAGE_READERS),
    maxBytes: z.number().int().min(WORKTREE_PS_PAGE_MIN_BYTES).max(WORKTREE_PS_PAGE_MAX_BYTES)
  })
)

export const WorktreePsPageContinue = lazyZodSchema(() =>
  z.strictObject({
    cursor: z.string().regex(WORKTREE_PS_PAGE_CURSOR_PATTERN),
    offset: z.number().int().min(0).max(WORKTREE_PS_PAGED_LIMIT)
  })
)

/** Raw paged request bodies, checked before any legacy coercion or key stripping. */
const PagedStartParams = lazyZodSchema(() =>
  z.strictObject({
    limit: z.literal(WORKTREE_PS_PAGED_LIMIT),
    afterSnapshotId: z.string().min(1).max(128).nullable(),
    acceptRowDelta: z.literal(true),
    page: WorktreePsPageStart,
    supportsWorktreeVisibilitySourceDefaults: z.literal(true).optional()
  })
)

const PagedContinueParams = lazyZodSchema(() =>
  z.strictObject({
    page: WorktreePsPageContinue,
    supportsWorktreeVisibilitySourceDefaults: z.literal(true).optional()
  })
)

// Fixed, short and value-free: a paged refusal never echoes what the caller sent.
const PAGED_ISSUE_BY_FIELD: Readonly<Record<string, string>> = {
  limit: 'PAGE_LIMIT',
  afterSnapshotId: 'PAGE_AFTER',
  acceptRowDelta: 'PAGE_DELTA',
  reader: 'PAGE_READER',
  maxBytes: 'PAGE_MAX_BYTES',
  cursor: 'PAGE_CURSOR',
  offset: 'PAGE_OFFSET',
  supportsWorktreeVisibilitySourceDefaults: 'PAGE_VISIBILITY'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function hasWorktreePsPage(params: unknown): boolean {
  return isPlainObject(params) && Object.hasOwn(params, 'page')
}

/** One fixed message for a malformed paged request; null when the raw value is not a paged request. */
export function pagedWorktreePsIssue(raw: unknown): string | null {
  if (!isPlainObject(raw) || !Object.hasOwn(raw, 'page')) {
    return null
  }
  const page = raw.page
  if (!isPlainObject(page)) {
    return 'PAGE_SHAPE'
  }
  const schema = Object.hasOwn(page, 'cursor') ? PagedContinueParams : PagedStartParams
  const parsed = schema.safeParse(raw)
  if (parsed.success) {
    return null
  }
  const issue = parsed.error.issues[0]
  if (!issue) {
    return 'PAGE_INVALID'
  }
  if (issue.code === 'unrecognized_keys') {
    return 'PAGE_UNKNOWN_KEY'
  }
  const field = issue.path.findLast((part) => typeof part === 'string')
  return (typeof field === 'string' && PAGED_ISSUE_BY_FIELD[field]) || 'PAGE_INVALID'
}

/** Paging refusals; each carries only bounded, allowlisted data. */
export const WORKTREE_PS_PAGE_ERROR_CODES = [
  'page_owner_required',
  'page_busy',
  'page_cursor_expired',
  'page_cursor_mismatch',
  'page_row_too_large',
  'page_envelope_too_large',
  'page_catalog_too_large',
  'page_limit_capacity',
  'page_bound_internal',
  'page_internal'
] as const
export type WorktreePsPageErrorCode = (typeof WORKTREE_PS_PAGE_ERROR_CODES)[number]
