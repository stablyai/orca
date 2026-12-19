import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const pullRequestPageSurfaceSchema = lazyZodSchema(() =>
  z.enum(['sidebar', 'editor_tab', 'folder_sidebar'])
)

const pullRequestPageActionSchemaEnum = lazyZodSchema(() =>
  z.enum([
    'merge',
    'auto_merge',
    'merge_method_changed',
    'mark_ready',
    'convert_to_draft',
    'close',
    'reopen',
    'delete_workspace',
    'open_external',
    'copy_link',
    'link_review',
    'unlink_review',
    'ai_fix_checks',
    'ai_resolve_conflicts',
    'ai_resolve_comments',
    'ai_queue_comments_send',
    'checks_list_expanded',
    'check_log_expanded',
    'rerun_failed_checks',
    'copy_branch',
    'edit_title',
    'edit_description',
    'edit_reviewers',
    'edit_labels',
    'activity_filter_changed',
    'post_comment',
    'reply_comment',
    'resolve_thread',
    'unresolve_thread',
    'create_review'
  ])
)

export const pullRequestPageOpenedSchema = lazyZodSchema(() =>
  z
    .object({
      surface: pullRequestPageSurfaceSchema,
      source: z.enum(['activity_bar', 'shortcut', 'source_control_link', 'pr_created', 'cmd_j']),
      has_review: z.boolean(),
      provider: z.enum(['github', 'gitlab', 'other', 'none'])
    })
    .strict()
)

export const pullRequestPageActionSchema = lazyZodSchema(() =>
  z
    .object({
      surface: pullRequestPageSurfaceSchema,
      provider: z.enum(['github', 'gitlab', 'other']),
      action: pullRequestPageActionSchemaEnum,
      placement: z
        .enum([
          'header',
          'overflow_menu',
          'properties',
          'checks_drawer',
          'description',
          'activity',
          'empty_state'
        ])
        .optional(),
      detail: z
        .enum(['all', 'comments', 'agents', 'merge', 'squash', 'rebase', 'draft', 'ready'])
        .optional()
    })
    .strict()
)

export const pullRequestSidebarEventSchemas = {
  pull_request_page_opened: pullRequestPageOpenedSchema,
  pull_request_page_action: pullRequestPageActionSchema
} as const
