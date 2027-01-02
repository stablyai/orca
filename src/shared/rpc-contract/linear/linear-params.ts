import { z } from 'zod'
import { LINEAR_ISSUE_LIST_MAX_TEAM_IDS } from '../../linear/issue-attribute-filter'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  OptionalFiniteNumber,
  OptionalString,
  ClientWriteId,
  requiredString
} from '../rpc-param-primitives'

const VALID_CUSTOM_VIEW_MODELS = ['issue', 'project'] as const

const LinearPriority = lazyZodSchema(() => z.number().int().min(0).max(4).optional())

const LinearLabelIds = lazyZodSchema(() => z.array(requiredString('Invalid label ID')).optional())

export const Connect = lazyZodSchema(() =>
  z.object({
    apiKey: requiredString('Invalid API key')
  })
)

export const WorkspaceSelection = lazyZodSchema(() =>
  z
    .object({
      workspaceId: OptionalString
    })
    .optional()
)

const ConcreteWorkspaceId = requiredString('Concrete Linear workspace ID is required').refine(
  (value) => value !== 'all',
  'Concrete Linear workspace ID is required'
)

export const SelectWorkspace = lazyZodSchema(() =>
  z.object({
    workspaceId: requiredString('Workspace ID is required')
  })
)

export const SearchIssues = lazyZodSchema(() =>
  z.object({
    query: requiredString('Missing query'),
    filter: z.enum(['open', 'completed']).optional(),
    teamIds: z.array(z.uuid()).max(LINEAR_ISSUE_LIST_MAX_TEAM_IDS).optional(),
    limit: OptionalFiniteNumber,
    workspaceId: OptionalString
  })
)

export const CreateIssue = lazyZodSchema(() =>
  z.object({
    teamId: requiredString('Team ID is required'),
    title: requiredString('Title is required'),
    description: OptionalString,
    workspaceId: OptionalString,
    parentIssueId: OptionalString,
    projectId: z.union([z.string(), z.null()]).optional(),
    stateId: OptionalString,
    priority: LinearPriority,
    assigneeId: z.union([z.string(), z.null()]).optional(),
    labelIds: LinearLabelIds,
    clientWriteId: ClientWriteId.optional()
  })
)

export const IssueId = lazyZodSchema(() =>
  z.object({
    id: requiredString('Issue ID is required'),
    workspaceId: OptionalString
  })
)

export const IssueComment = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    body: requiredString('Comment body is required').refine(
      (body) => body.trim().length > 0,
      'Comment body is required'
    ),
    workspaceId: OptionalString,
    clientWriteId: ClientWriteId.optional()
  })
)

export const ListProjects = lazyZodSchema(() =>
  z
    .object({
      query: OptionalString,
      limit: OptionalFiniteNumber,
      workspaceId: OptionalString,
      force: z.boolean().optional()
    })
    .optional()
)

export const ProjectId = lazyZodSchema(() =>
  z.object({
    id: requiredString('Project ID is required'),
    workspaceId: ConcreteWorkspaceId,
    force: z.boolean().optional()
  })
)

export const ProjectIssues = lazyZodSchema(() =>
  z.object({
    projectId: requiredString('Project ID is required'),
    limit: OptionalFiniteNumber,
    workspaceId: ConcreteWorkspaceId,
    force: z.boolean().optional()
  })
)

export const ListCustomViews = lazyZodSchema(() =>
  z.object({
    model: z.enum(VALID_CUSTOM_VIEW_MODELS),
    limit: OptionalFiniteNumber,
    workspaceId: OptionalString,
    force: z.boolean().optional()
  })
)

export const CustomViewId = lazyZodSchema(() =>
  z.object({
    viewId: requiredString('Custom view ID is required'),
    model: z.enum(VALID_CUSTOM_VIEW_MODELS),
    workspaceId: ConcreteWorkspaceId,
    force: z.boolean().optional()
  })
)

export const CustomViewContents = lazyZodSchema(() =>
  z.object({
    viewId: requiredString('Custom view ID is required'),
    limit: OptionalFiniteNumber,
    workspaceId: ConcreteWorkspaceId,
    force: z.boolean().optional()
  })
)

export const TeamId = lazyZodSchema(() =>
  z.object({
    teamId: requiredString('Team ID is required'),
    workspaceId: OptionalString
  })
)

export const IssueUpdate = lazyZodSchema(() =>
  z.object({
    id: requiredString('Issue ID is required'),
    workspaceId: OptionalString,
    updates: z.object({
      stateId: OptionalString,
      title: OptionalString,
      description: z.string().optional(),
      baseDescription: z.string().optional(),
      unconfirmedDescriptions: z.array(z.string()).optional(),
      assigneeId: z.union([z.string(), z.null()]).optional(),
      estimate: z.union([z.number().int().min(0), z.null()]).optional(),
      priority: z.number().int().min(0).max(4).optional(),
      labelIds: z.array(z.string()).optional(),
      addedLabelIds: z.array(z.string()).optional(),
      removedLabelIds: z.array(z.string()).optional(),
      projectId: z.union([z.string(), z.null()]).optional()
    })
  })
)

export const LinearIssueCommentsParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    workspaceId: OptionalString
  })
)
