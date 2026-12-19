import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { BotGroup, BotGroupMessage } from './bot-group'

/**
 * The narrow, formal surface for task-owned bot groups (ADR-0001).
 *
 * Owner desktop RPCs under `bots.groups.*` stay owner-only. The `bots.taskGroups.*`
 * methods wrap only what a local task launcher (Jack13 through `orca group ...`) needs:
 * create from an approved task card, list/show, send a text post, export, and
 * archive-verified delete. There is no update/stop/reorder/thread administration here.
 */

export const TASK_GROUP_TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const TASK_GROUP_TEMPLATE_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/
export const TASK_GROUP_TEMPLATE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
export const TASK_GROUP_SHA256_PATTERN = /^[a-f0-9]{64}$/

const TaskId = lazyZodSchema(() =>
  z.string().regex(TASK_GROUP_TASK_ID_PATTERN, 'taskId must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}')
)
const Sha256 = lazyZodSchema(() =>
  z
    .string()
    .regex(TASK_GROUP_SHA256_PATTERN, 'expected a lowercase 64-character SHA-256 hex digest')
)
const ApprovedAt = lazyZodSchema(() =>
  z
    .string()
    .regex(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/,
      'approvedAt must be an ISO-8601 timestamp with timezone'
    )
    .refine((value) => !Number.isNaN(Date.parse(value)), 'approvedAt must be a real timestamp')
)

/** The task type and template revision whose roster and gates the Owner approved. */
export const TaskGroupTemplateRef = lazyZodSchema(() =>
  z.object({
    name: z.string().regex(TASK_GROUP_TEMPLATE_NAME_PATTERN, 'invalid template name'),
    version: z.string().regex(TASK_GROUP_TEMPLATE_VERSION_PATTERN, 'invalid template version')
  })
)

/** The Owner's approval as recorded in the separate approval file. This is a procedural gate
 *  on the same OS user, not a cryptographic signature. */
export const TaskGroupApprovalStamp = lazyZodSchema(() =>
  z.object({
    approvedBy: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((value) => !/\p{Cc}/u.test(value), 'approvedBy cannot contain control characters'),
    approvedAt: ApprovedAt
  })
)

/** Approval file written by the Owner after reviewing the task card bytes. */
export const TaskGroupApprovalFile = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    kind: z.literal('orca-task-group-approval'),
    taskId: TaskId,
    taskCardSha256: Sha256,
    approvedBy: TaskGroupApprovalStamp.shape.approvedBy,
    approvedAt: ApprovedAt
  })
)

/** Request file Jack13 hands to `orca group create`. File paths are relative to this file
 *  (or absolute). Members/defaultResponder are bot ids or names; the CLI resolves them. */
export const TaskGroupLaunchRequest = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(1),
      taskId: TaskId,
      template: TaskGroupTemplateRef,
      groupName: z
        .string()
        .trim()
        .min(1, 'Missing groupName')
        .max(64)
        .refine((value) => !/\p{Cc}/u.test(value), 'groupName cannot contain control characters'),
      members: z.array(z.string().min(1)).min(1).max(32),
      defaultResponder: z.string().min(1),
      taskCard: z.string().min(1),
      approval: z.string().min(1)
    })
    .superRefine((value, ctx) => {
      if (new Set(value.members).size !== value.members.length) {
        ctx.addIssue({ code: 'custom', path: ['members'], message: 'members must be unique' })
      }
      if (!value.members.includes(value.defaultResponder)) {
        ctx.addIssue({
          code: 'custom',
          path: ['defaultResponder'],
          message: 'defaultResponder must be one of members'
        })
      }
    })
)

/** Metadata persisted on the group record, so a task id maps to at most one group and an
 *  archive can be checked against the exact approved launch request. */
export const TaskGroupBinding = lazyZodSchema(() =>
  z.object({
    taskId: TaskId,
    template: TaskGroupTemplateRef,
    taskCardSha256: Sha256,
    approval: TaskGroupApprovalStamp,
    requestFingerprint: Sha256
  })
)

/** RPC input for creating a task group. `botIds` is already resolved to local ids and is
 *  normalized so `botIds[0] === defaultResponderBotId`; it therefore sets Orca's native
 *  create-time default responder explicitly. `remoteBots` is deliberately absent. */
export const TaskGroupCreate = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(1),
      taskId: TaskId,
      template: TaskGroupTemplateRef,
      groupName: z
        .string()
        .trim()
        .min(1, 'Missing groupName')
        .max(64)
        .refine((value) => !/\p{Cc}/u.test(value), 'groupName cannot contain control characters'),
      botIds: z.array(z.string().min(1)).min(1).max(32),
      defaultResponderBotId: z.string().min(1),
      taskCardSha256: Sha256,
      approval: TaskGroupApprovalStamp
    })
    .superRefine((value, ctx) => {
      if (new Set(value.botIds).size !== value.botIds.length) {
        ctx.addIssue({ code: 'custom', path: ['botIds'], message: 'botIds must be unique' })
      }
      if (value.botIds[0] !== value.defaultResponderBotId) {
        ctx.addIssue({
          code: 'custom',
          path: ['botIds'],
          message: 'defaultResponderBotId must be botIds[0]'
        })
      }
    })
)

export const TaskGroupRead = lazyZodSchema(() =>
  z.object({
    groupId: z.string().min(1),
    threadId: z.string().min(1).optional(),
    beforeSequence: z.number().int().positive().optional(),
    includeReplies: z.boolean().optional()
  })
)

export const TaskGroupSend = lazyZodSchema(() =>
  z.object({
    groupId: z.string().min(1),
    revision: z.number().int().positive(),
    messageId: z.string().uuid(),
    followUps: z.enum(['steer', 'queue']).optional(),
    text: z.string().trim().min(1, 'Message text is required').max(100_000)
  })
)

export const TaskGroupExport = lazyZodSchema(() => z.object({ groupId: z.string().min(1) }))

export const TaskGroupDelete = lazyZodSchema(() =>
  z.object({
    groupId: z.string().min(1),
    archiveManifestPath: z.string().trim().min(1).max(4096)
  })
)

/** Manifest written by `orca group archive` beside the immutable snapshot it describes. */
export const TaskGroupArchiveManifest = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    kind: z.literal('orca-task-group-archive'),
    groupId: z.string().min(1),
    taskId: TaskId,
    exportedAt: ApprovedAt,
    snapshot: z.object({
      file: z.string().min(1).max(255),
      bytes: z.number().int().positive(),
      sha256: Sha256
    })
  })
)

export type TaskGroupTemplateRef = z.infer<typeof TaskGroupTemplateRef>
export type TaskGroupApprovalStamp = z.infer<typeof TaskGroupApprovalStamp>
export type TaskGroupApprovalFile = z.infer<typeof TaskGroupApprovalFile>
export type TaskGroupLaunchRequest = z.infer<typeof TaskGroupLaunchRequest>
export type TaskGroupBinding = z.infer<typeof TaskGroupBinding>
export type TaskGroupCreate = z.infer<typeof TaskGroupCreate>
export type TaskGroupRead = z.infer<typeof TaskGroupRead>
export type TaskGroupSend = z.infer<typeof TaskGroupSend>
export type TaskGroupExport = z.infer<typeof TaskGroupExport>
export type TaskGroupDelete = z.infer<typeof TaskGroupDelete>
export type TaskGroupArchiveManifest = z.infer<typeof TaskGroupArchiveManifest>

export const TASK_GROUP_ARCHIVE_SNAPSHOT_SCHEMA_VERSION = 1 as const

export type TaskGroupCreateResult = { group: BotGroup; created: boolean }

/** Complete stored state of one task group: record, binding and every post/turn in all rooms. */
export type TaskGroupSnapshot = {
  schemaVersion: typeof TASK_GROUP_ARCHIVE_SNAPSHOT_SCHEMA_VERSION
  group: BotGroup
  messages: BotGroupMessage[]
}

export type TaskGroupExportPayload = {
  groupId: string
  taskId: string
  groupRevision: number
  exportedAt: string
  snapshotSha256: string
  snapshot: TaskGroupSnapshot
}

export type TaskGroupDeleteResult = {
  deleted: true
  alreadyDeleted?: true
  groupId: string
  taskId: string
  snapshotSha256: string
  archiveManifestPath: string
}

/** Deterministic JSON: object keys sorted, undefined object properties omitted, undefined array
 *  items written as null, exactly as JSON.stringify would drop/write them. Used for hashes that
 *  both the host and the CLI must reproduce byte-for-byte. */
export function taskGroupCanonicalJson(value: unknown): string {
  if (value === null) {
    return 'null'
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Cannot canonicalize a non-finite number')
    }
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : taskGroupCanonicalJson(item))).join(',')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const fields = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${taskGroupCanonicalJson(record[key])}`)
    return `{${fields.join(',')}}`
  }
  throw new TypeError(`Cannot canonicalize value of type ${typeof value}`)
}

/** The stable object hashed into a TaskGroupBinding requestFingerprint. */
export function taskGroupCreateFingerprintInput(params: TaskGroupCreate) {
  return {
    schemaVersion: params.schemaVersion,
    taskId: params.taskId,
    template: params.template,
    groupName: params.groupName,
    botIds: params.botIds,
    defaultResponderBotId: params.defaultResponderBotId,
    taskCardSha256: params.taskCardSha256,
    approval: params.approval
  }
}
