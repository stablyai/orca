import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  editorExternalChangeConflictActionSchema,
  editorExternalChangeConflictShownSchema
} from './telemetry-feature-education-event-schemas'

const WORKFLOW_OUTCOME_INSTALL_ID_PREFIX = '00'
export type WorkflowOutcomeEventName =
  | 'git_remote_outcome'
  | 'workspace_delete_outcome'
  | 'editor_external_refresh_outcome'
export type WorkflowOutcomeResultClass = 'success' | 'blocked' | 'failed'
const GIT_OPS = ['sync', 'push', 'pull', 'force_push', 'fast_forward'] as const
const DELETE_MODES = ['confirmed', 'force_override', 'always_force', 'archive_override'] as const
const EDITOR_OPS = ['content', 'diff', 'watch_install', 'watch_lost'] as const
const GIT_STAGES = ['fetch', 'upstream', 'pull', 'push', 'verify'] as const
const DELETE_ARCHIVES = ['none_reported', 'ran', 'skipped', 'failed', 'waived'] as const
const strict = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict()
const [lit, oneOf] = [z.literal, z.enum]

const gitRemoteOutcomeSchema = lazyZodSchema(() => {
  const [operation, stage] = [oneOf(GIT_OPS), oneOf(GIT_STAGES)]
  const blocked = oneOf([
    'force_push_required',
    'diverged_twins',
    'ff_only',
    'non_fast_forward',
    'lease_rejected',
    'unresolved_merge',
    'merge_conflict',
    'local_changes',
    'untracked_files',
    'push_hook',
    'no_upstream'
  ])
  const failed = oneOf([
    'authentication',
    'permission',
    'network',
    'timeout',
    'submodule_push',
    'tracking_setup',
    'member_verification',
    'fetch_failed',
    'upstream_read_failed',
    'pull_failed',
    'push_failed'
  ])
  return z.discriminatedUnion('result', [
    strict({ operation, stage, result: lit('success') }),
    strict({
      operation: oneOf(['sync', 'pull', 'fast_forward']),
      stage,
      result: lit('success_with_stash_conflict')
    }),
    strict({ operation, stage, result: lit('blocked'), reason: blocked }),
    strict({ operation, stage, result: lit('failed'), reason: failed })
  ])
})
const workspaceDeleteOutcomeSchema = lazyZodSchema(() => {
  const [mode, archive] = [oneOf(DELETE_MODES), oneOf(DELETE_ARCHIVES)]
  const blocked = oneOf([
    'submodule_guard',
    'submodules',
    'dirty',
    'orphan-directory',
    'missing-registration',
    'unstopped-pty',
    'running-agent-session',
    'running-agent-session-live',
    'locked',
    'unsaved_drafts',
    'archive_failed',
    'checkout_replaced',
    'checkout_unconfirmed',
    'mount_inside',
    'checkout_linked',
    'folder_unreadable',
    'host_update_required'
  ])
  const failed = oneOf([
    'host_selection',
    'offline',
    'reply_lost',
    'permission',
    'timeout',
    'archive_preparation',
    'removal_dispatch',
    'local_cleanup'
  ])
  return z.discriminatedUnion('result', [
    strict({ mode, archive, result: lit('success') }),
    strict({ mode, archive, result: lit('mirror_only') }),
    strict({ mode, archive, result: lit('blocked'), reason: blocked }),
    strict({ mode, archive, result: lit('failed'), reason: failed })
  ])
})
const editorExternalRefreshOutcomeSchema = lazyZodSchema(() => {
  const [failed, base] = [lit('failed'), ['missing', 'permission', 'offline', 'timeout'] as const]
  const watch = oneOf(['watch_unavailable', 'watch_rejected'])
  return z.union([
    strict({ operation: oneOf(['content', 'diff', 'watch_install']), result: lit('success') }),
    strict({ operation: oneOf(['content', 'diff']), result: lit('unsupported') }),
    strict({ operation: lit('content'), result: failed, reason: oneOf([...base, 'read_failed']) }),
    strict({ operation: lit('diff'), result: failed, reason: oneOf([...base, 'diff_failed']) }),
    strict({ operation: lit('watch_install'), result: failed, reason: watch }),
    strict({ operation: lit('watch_lost'), result: failed, reason: lit('watch_lost') })
  ])
})
export const workflowOutcomeEventSchemas = {
  editor_external_change_conflict_shown: editorExternalChangeConflictShownSchema,
  editor_external_change_conflict_action: editorExternalChangeConflictActionSchema,
  git_remote_outcome: gitRemoteOutcomeSchema,
  workspace_delete_outcome: workspaceDeleteOutcomeSchema,
  editor_external_refresh_outcome: editorExternalRefreshOutcomeSchema
} as const

type EvName = WorkflowOutcomeEventName
type ResCls = WorkflowOutcomeResultClass
const SLOTS: Record<EvName, readonly [number, readonly string[], string]> = {
  git_remote_outcome: [0, GIT_OPS, 'success_with_stash_conflict'],
  workspace_delete_outcome: [15, DELETE_MODES, 'mirror_only'],
  editor_external_refresh_outcome: [27, EDITOR_OPS, 'unsupported']
}
export const isWorkflowOutcomeEventName = (n: string): n is EvName => Object.hasOwn(SLOTS, n)
export const isWorkflowOutcomeSampledInstallId = (id: unknown): boolean =>
  typeof id === 'string' && id.startsWith(WORKFLOW_OUTCOME_INSTALL_ID_PREFIX)
// 15 Git + 12 delete + 12 editor = 39 bounded session slots (indices 0..38).
export const workflowOutcomeSlotForParts = (ev: EvName, key: string, cls: ResCls) => {
  const [base, keys] = SLOTS[ev]
  const idx = keys.indexOf(key)
  return idx === -1 ? null : base + idx * 3 + (cls === 'success' ? 0 : cls === 'blocked' ? 1 : 2)
}
export function workflowOutcomeSlotFromProps(name: string, props: unknown): number | null {
  if (!isWorkflowOutcomeEventName(name) || !props || typeof props !== 'object') {
    return null
  }
  const key =
    name === 'workspace_delete_outcome'
      ? 'mode' in props && props.mode
      : 'operation' in props && props.operation
  const res = 'result' in props ? props.result : 0
  const cls: ResCls | null =
    res === 'success' || res === SLOTS[name][2]
      ? 'success'
      : res === 'failed'
        ? 'failed'
        : res === 'blocked' && name !== 'editor_external_refresh_outcome'
          ? 'blocked'
          : null
  return typeof key === 'string' && cls ? workflowOutcomeSlotForParts(name, key, cls) : null
}
