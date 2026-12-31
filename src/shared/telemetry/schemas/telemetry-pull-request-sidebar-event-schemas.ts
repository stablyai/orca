import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Closed enums and booleans only: never include repo slugs, URLs, branch names, titles, comments, file paths, or usernames.
export const PULL_REQUEST_SIDEBAR_SAMPLE_RATE = 0.1 as const

const SAMPLE_BUCKETS = 10_000
const SAMPLE_THRESHOLD = PULL_REQUEST_SIDEBAR_SAMPLE_RATE * SAMPLE_BUCKETS
const SAMPLE_COHORT = 'pull-request-sidebar'

/** Deterministic 10% per-install cohort shared by renderer and main so unsampled installs skip IPC and both processes agree. */
export function isPullRequestSidebarSampledInstallId(installId: unknown): boolean {
  if (typeof installId !== 'string' || installId.length === 0) {
    return false
  }
  const input = `${SAMPLE_COHORT}:${installId}`
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % SAMPLE_BUCKETS < SAMPLE_THRESHOLD
}

export const PULL_REQUEST_PAGE_SURFACES = ['sidebar', 'editor_tab', 'folder_sidebar'] as const
export const PULL_REQUEST_PAGE_PROVIDERS = ['github', 'gitlab', 'bitbucket', 'unknown'] as const
export const PULL_REQUEST_PAGE_TABS = ['overview', 'activity', 'checks', 'changes'] as const
export const PULL_REQUEST_PAGE_STATES = [
  'open',
  'draft',
  'merged',
  'closed',
  'no_pr',
  'loading'
] as const
export const PULL_REQUEST_PAGE_ENTRIES = [
  'tab_click',
  'shortcut',
  'pr_created',
  'header_link',
  'cmd_j',
  'other'
] as const
export const PULL_REQUEST_PAGE_ACTIONS = [
  'switch_tab',
  'merge',
  'squash_merge',
  'rebase_merge',
  'auto_merge',
  'mark_ready',
  'convert_draft',
  'close_pr',
  'reopen_pr',
  'delete_workspace',
  'fix_checks',
  'resolve_conflicts',
  'resolve_comments',
  'rerun_check',
  'open_external',
  'copy_link',
  'edit_title',
  'edit_description',
  'edit_labels',
  'edit_reviewers',
  'post_comment',
  'reply_comment',
  'resolve_thread',
  'toggle_viewed',
  'open_diff_in_editor',
  'refresh',
  'pick_pr',
  'link_review',
  'unlink_review'
] as const

const surfaceSchema = lazyZodSchema(() => z.enum(PULL_REQUEST_PAGE_SURFACES))
const providerSchema = lazyZodSchema(() => z.enum(PULL_REQUEST_PAGE_PROVIDERS))
const tabSchema = lazyZodSchema(() => z.enum(PULL_REQUEST_PAGE_TABS))

export const pullRequestPageOpenedSchema = lazyZodSchema(() =>
  z
    .object({
      surface: surfaceSchema,
      provider: providerSchema,
      tab: tabSchema,
      state: z.enum(PULL_REQUEST_PAGE_STATES),
      has_multiple_prs: z.boolean(),
      entry: z.enum(PULL_REQUEST_PAGE_ENTRIES)
    })
    .strict()
)

export const pullRequestPageActionSchema = lazyZodSchema(() =>
  z
    .object({
      surface: surfaceSchema,
      provider: providerSchema,
      tab: tabSchema,
      action: z.enum(PULL_REQUEST_PAGE_ACTIONS)
    })
    .strict()
)

export const pullRequestSidebarEventSchemas = {
  pull_request_page_opened: pullRequestPageOpenedSchema,
  pull_request_page_action: pullRequestPageActionSchema
} as const
