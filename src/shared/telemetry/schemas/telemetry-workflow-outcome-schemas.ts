import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  editorExternalChangeConflictActionSchema,
  editorExternalChangeConflictShownSchema
} from './telemetry-feature-education-event-schemas'

export const WORKFLOW_OUTCOME_INSTALL_ID_PREFIX = '00'
export type WorkflowOutcomeEventName =
  | 'git_remote_outcome'
  | 'workspace_delete_outcome'
  | 'editor_external_refresh_outcome'
export type WorkflowOutcomeResultClass = 'success' | 'blocked' | 'failed'
type Ev = WorkflowOutcomeEventName
type Cls = WorkflowOutcomeResultClass

export const GIT_OPS = ['sync', 'push', 'pull', 'force_push', 'fast_forward'] as const
const GIT_STAGES = ['fetch', 'upstream', 'pull', 'push', 'verify'] as const
const GIT_BLOCKED = [
  ...(['force_push_required', 'diverged_twins', 'ff_only', 'non_fast_forward'] as const),
  ...(['lease_rejected', 'unresolved_merge', 'merge_conflict', 'local_changes'] as const),
  ...(['untracked_files', 'push_hook', 'no_upstream'] as const)
] as const
const GIT_FAILED = [
  ...(['authentication', 'permission', 'network', 'timeout', 'submodule_push'] as const),
  ...(['tracking_setup', 'member_verification', 'fetch_failed'] as const),
  ...(['upstream_read_failed', 'pull_failed', 'push_failed'] as const)
] as const
export const DELETE_MODES = [
  'confirmed',
  'force_override',
  'always_force',
  'archive_override'
] as const
const DELETE_ARCHIVES = ['none_reported', 'ran', 'skipped', 'failed', 'waived'] as const
const DELETE_BLOCKED = [
  ...(['submodule_guard', 'submodules', 'dirty', 'orphan-directory'] as const),
  ...(['missing-registration', 'unstopped-pty', 'running-agent-session'] as const),
  ...(['running-agent-session-live', 'locked', 'unsaved_drafts', 'archive_failed'] as const),
  ...(['checkout_replaced', 'checkout_unconfirmed', 'host_update_required'] as const)
] as const
const DELETE_FAILED = [
  ...(['host_selection', 'offline', 'reply_lost', 'permission'] as const),
  ...(['timeout', 'archive_preparation', 'removal_dispatch', 'local_cleanup'] as const)
] as const
export const EDITOR_OPS = ['content', 'diff', 'watch_install', 'watch_lost'] as const

export type GitRemoteOutcomeOperation = (typeof GIT_OPS)[number]
export type GitRemoteOutcomeStage = (typeof GIT_STAGES)[number]
export type GitRemoteBlockedReason = (typeof GIT_BLOCKED)[number]
export type GitRemoteFailedReason = (typeof GIT_FAILED)[number]
export type WorkspaceDeleteOutcomeMode = (typeof DELETE_MODES)[number]
export type WorkspaceDeleteArchive = (typeof DELETE_ARCHIVES)[number]
export type WorkspaceDeleteBlockedReason = (typeof DELETE_BLOCKED)[number]
export type WorkspaceDeleteFailedReason = (typeof DELETE_FAILED)[number]

const o = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict()
const [l, e] = [z.literal, z.enum]

export const gitRemoteOutcomeSchema = lazyZodSchema(() => {
  const [operation, stage] = [e(GIT_OPS), e(GIT_STAGES)]
  const stashOp = e(['sync', 'pull', 'fast_forward'])
  return z.discriminatedUnion('result', [
    o({ operation, stage, result: l('success') }),
    o({ operation: stashOp, stage, result: l('success_with_stash_conflict') }),
    o({ operation, stage, result: l('blocked'), reason: e(GIT_BLOCKED) }),
    o({ operation, stage, result: l('failed'), reason: e(GIT_FAILED) })
  ])
})

export const workspaceDeleteOutcomeSchema = lazyZodSchema(() => {
  const [mode, archive] = [e(DELETE_MODES), e(DELETE_ARCHIVES)]
  return z.discriminatedUnion('result', [
    o({ mode, archive, result: l('success') }),
    o({ mode, archive, result: l('mirror_only') }),
    o({ mode, archive, result: l('blocked'), reason: e(DELETE_BLOCKED) }),
    o({ mode, archive, result: l('failed'), reason: e(DELETE_FAILED) })
  ])
})

export const editorExternalRefreshOutcomeSchema = lazyZodSchema(() => {
  const [f, r] = [l('failed'), ['missing', 'permission', 'offline', 'timeout'] as const]
  const wR = e(['watch_unavailable', 'watch_rejected'])
  return z.union([
    o({ operation: e(['content', 'diff', 'watch_install']), result: l('success') }),
    o({ operation: e(['content', 'diff']), result: l('unsupported') }),
    o({ operation: l('content'), result: f, reason: e([...r, 'read_failed']) }),
    o({ operation: l('diff'), result: f, reason: e([...r, 'diff_failed']) }),
    o({ operation: l('watch_install'), result: f, reason: wR }),
    o({ operation: l('watch_lost'), result: f, reason: l('watch_lost') })
  ])
})

export const workflowOutcomeEventSchemas = {
  editor_external_change_conflict_shown: editorExternalChangeConflictShownSchema,
  editor_external_change_conflict_action: editorExternalChangeConflictActionSchema,
  git_remote_outcome: gitRemoteOutcomeSchema,
  workspace_delete_outcome: workspaceDeleteOutcomeSchema,
  editor_external_refresh_outcome: editorExternalRefreshOutcomeSchema
} as const

const SLOTS: Record<Ev, readonly [number, readonly string[], string]> = {
  git_remote_outcome: [0, GIT_OPS, 'success_with_stash_conflict'],
  workspace_delete_outcome: [15, DELETE_MODES, 'mirror_only'],
  editor_external_refresh_outcome: [27, EDITOR_OPS, 'unsupported']
}

export const isWorkflowOutcomeEventName = (n: string): n is Ev => Object.hasOwn(SLOTS, n)
export const isWorkflowOutcomeSampledInstallId = (id: unknown): boolean =>
  typeof id === 'string' && id.startsWith(WORKFLOW_OUTCOME_INSTALL_ID_PREFIX)

// 15 Git + 12 delete + 12 editor = 39 bounded session slots (indices 0..38).
export function workflowOutcomeSlotForParts(ev: Ev, key: string, cls: Cls) {
  const [base, list] = SLOTS[ev]
  const i = list.indexOf(key)
  return i === -1 ? null : base + i * 3 + (cls === 'success' ? 0 : cls === 'blocked' ? 1 : 2)
}

export function workflowOutcomeSlotFromProps(name: string, props: unknown): number | null {
  if (!isWorkflowOutcomeEventName(name) || props === null || typeof props !== 'object') {
    return null
  }
  const key =
    name === 'workspace_delete_outcome'
      ? 'mode' in props && props.mode
      : 'operation' in props && props.operation
  const r = 'result' in props ? props.result : 0
  const cls =
    r === 'success' || r === SLOTS[name][2]
      ? 'success'
      : r === 'failed'
        ? 'failed'
        : r === 'blocked' && name !== 'editor_external_refresh_outcome'
          ? 'blocked'
          : null
  return typeof key === 'string' && cls !== null
    ? workflowOutcomeSlotForParts(name, key, cls)
    : null
}
