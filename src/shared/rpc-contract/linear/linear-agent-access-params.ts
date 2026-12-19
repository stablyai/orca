import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalFiniteNumber, OptionalString, requiredString } from '../rpc-param-primitives'
import { OptionalLinearTemplateId } from './linear-params'

export const LINEAR_DUE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export const LinearDueDate = lazyZodSchema(() =>
  z.string().refine((value) => LINEAR_DUE_DATE_PATTERN.test(value), {
    message: 'Linear due dates must use YYYY-MM-DD'
  })
)

export const OptionalLinearDueDate = lazyZodSchema(() => LinearDueDate.optional())

export const OptionalLinearDueDateOrClear = lazyZodSchema(() =>
  z.union([LinearDueDate, z.null()]).optional()
)

export const AgentSearchIssues = lazyZodSchema(() =>
  z.object({
    query: requiredString('Missing query'),
    limit: OptionalFiniteNumber,
    workspaceId: z.union([z.string(), z.literal('all')]).optional()
  })
)

export const LinearWorkspaceRead = lazyZodSchema(() =>
  z.object({
    workspaceId: z.union([z.string(), z.literal('all')]).optional()
  })
)

export const LinearTeamLookup = lazyZodSchema(() =>
  z.object({
    teamInput: requiredString('Missing team'),
    workspaceId: OptionalString.refine((value) => value !== 'all', {
      message: '--workspace all is only valid for team list'
    })
  })
)

export const LinearIssueList = lazyZodSchema(() =>
  z.object({
    filter: z.enum(['assigned', 'created', 'all', 'completed', 'open']).optional(),
    teamInput: OptionalString,
    limit: OptionalFiniteNumber,
    workspaceId: z.union([z.string(), z.literal('all')]).optional()
  })
)

export const LinearProjectList = lazyZodSchema(() =>
  z.object({
    query: OptionalString,
    limit: OptionalFiniteNumber,
    workspaceId: z.union([z.string(), z.literal('all')]).optional()
  })
)

export const LinearIncludeFlags = lazyZodSchema(() =>
  z.object({
    comments: z.boolean(),
    children: z.boolean(),
    attachments: z.boolean(),
    relations: z.boolean(),
    activity: z.boolean().default(false)
  })
)

export const LinearCurrentContext = lazyZodSchema(() =>
  z
    .object({
      worktreeId: OptionalString,
      terminalHandle: OptionalString,
      cwd: OptionalString,
      remote: z.boolean().optional()
    })
    .optional()
)

const OptionalLinearProjectSelector = lazyZodSchema(() =>
  z.string().trim().min(1, 'Invalid project selector').nullable().optional()
)

const OptionalLinearAssigneeSelector = lazyZodSchema(() =>
  z.string().trim().min(1, 'Invalid assignee selector').nullable().optional()
)

export const LinearWriteTarget = lazyZodSchema(() =>
  z.object({
    input: OptionalString,
    current: z.boolean().optional(),
    workspaceId: OptionalString.refine((value) => value !== 'all', {
      message: '--workspace all is not valid for Linear writes'
    }),
    context: LinearCurrentContext
  })
)

export const AgentIssueContext = lazyZodSchema(() =>
  z.object({
    input: OptionalString,
    current: z.boolean().optional(),
    workspaceId: OptionalString,
    include: LinearIncludeFlags,
    depth: z.number().int().min(0).max(5),
    context: LinearCurrentContext
  })
)

export const LinearIssueSetState = lazyZodSchema(() =>
  LinearWriteTarget.extend({
    to: requiredString('Missing target state')
  })
)

export const LinearIssueUpdateTask = lazyZodSchema(() =>
  LinearWriteTarget.extend({
    operation: z.enum(['assignee', 'priority', 'estimate', 'dueDate', 'labels']),
    assigneeId: z.string().nullable().optional(),
    assigneeMe: z.boolean().optional(),
    priority: z.number().int().min(0).max(4).optional(),
    estimate: z.number().int().min(0).nullable().optional(),
    dueDate: OptionalLinearDueDateOrClear,
    labelMode: z.enum(['add', 'remove', 'set']).optional(),
    labels: z.array(z.string()).optional()
  })
)

export const LinearIssueAddComment = lazyZodSchema(() =>
  LinearWriteTarget.extend({
    body: requiredString('Missing comment body'),
    replyTo: OptionalString,
    writeId: OptionalString,
    // A bot's chat: its waking issue is refused and a teammate's request is tagged.
    callerSessionId: OptionalString
  })
)

const LinearCommentWorkspace = OptionalString.refine((value) => value !== 'all', {
  message: '--workspace all is not valid for Linear writes'
})

export const LinearCommentEdit = lazyZodSchema(() =>
  z.object({
    commentId: requiredString('Missing comment id'),
    body: requiredString('Missing comment body'),
    workspaceId: LinearCommentWorkspace
  })
)

export const LinearCommentDelete = lazyZodSchema(() =>
  z.object({
    commentId: requiredString('Missing comment id'),
    workspaceId: LinearCommentWorkspace
  })
)

export const LinearIssueRelationWrite = lazyZodSchema(() =>
  LinearWriteTarget.extend({
    relatedInput: requiredString('Missing related issue'),
    relationship: z.enum(['blocks', 'blockedBy', 'relatedTo', 'duplicateOf']),
    operation: z.enum(['add', 'remove'])
  })
)

export const LinearIssueAttachLink = lazyZodSchema(() =>
  LinearWriteTarget.extend({
    url: requiredString('Missing attachment URL'),
    title: OptionalString,
    writeId: OptionalString
  })
)

// '' is an explicit clear; whitespace-only stays omitted so templates can apply.
const OptionalLinearCreateBody = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) =>
      typeof value === 'string' && (value === '' || value.trim() !== '') ? value : undefined
    )
    .pipe(z.union([z.string(), z.undefined()]))
    .optional()
)

export const LinearIssueCreate = lazyZodSchema(() =>
  z
    .object({
      title: requiredString('Missing issue title'),
      body: OptionalLinearCreateBody,
      teamInput: OptionalString,
      teamKey: OptionalString,
      state: OptionalString,
      assignee: OptionalLinearAssigneeSelector,
      priority: z.number().int().min(0).max(4).optional(),
      estimate: z.number().int().min(0).nullable().optional(),
      dueDate: OptionalLinearDueDateOrClear,
      labels: z.array(z.string()).optional(),
      projectInput: OptionalLinearProjectSelector,
      parentInput: OptionalString,
      parentCurrent: z.boolean().optional(),
      templateId: OptionalLinearTemplateId,
      useDefaultTemplate: z.boolean().optional(),
      workspaceId: OptionalString.refine((value) => value !== 'all', {
        message: '--workspace all is not valid for Linear writes'
      }),
      writeId: OptionalString,
      context: LinearCurrentContext
    })
    .superRefine((value, ctx) => {
      if (value.templateId && value.useDefaultTemplate === true) {
        ctx.addIssue({
          code: 'custom',
          message: 'Use either --template or the default template, not both'
        })
      }
    })
)

export const LinearSaveIssue = lazyZodSchema(() =>
  LinearWriteTarget.extend({
    team: OptionalString,
    title: OptionalString,
    description: z.string().optional(),
    state: OptionalString,
    assignee: z.string().nullable().optional(),
    priority: z.number().int().min(0).max(4).optional(),
    estimate: z.number().int().min(0).nullable().optional(),
    dueDate: OptionalLinearDueDateOrClear,
    labels: z.array(z.string()).optional(),
    project: z.string().nullable().optional(),
    parentId: z.string().nullable().optional(),
    writeId: OptionalString
  })
)
