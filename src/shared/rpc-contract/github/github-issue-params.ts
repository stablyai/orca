import { z } from 'zod'
import {
  RepoWithGitHubAccountExpectation,
  RepoSelector,
  RepoWithGitHubTarget,
  SlugRepo
} from './github-repo-target-params'
import { ClientWriteId, requiredString } from '../rpc-param-primitives'
import { IssueUpdate } from './github-issue-update-params'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const Issue = lazyZodSchema(() =>
  RepoWithGitHubTarget.extend({ number: z.number().int().positive() })
)

export const CreateIssue = lazyZodSchema(() =>
  RepoSelector.extend({
    title: requiredString('Missing title'),
    body: z.string(),
    labels: z.array(z.string()).optional(),
    assignees: z.array(z.string()).optional(),
    clientWriteId: ClientWriteId.optional()
  })
)

export const UpdateIssue = lazyZodSchema(() =>
  RepoSelector.extend({
    ownerRepo: SlugRepo.optional(),
    number: z.number().int().positive(),
    updates: IssueUpdate
  })
)

export const IssueComment = lazyZodSchema(() =>
  RepoSelector.extend({
    number: z.number().int().positive(),
    body: requiredString('Comment body required'),
    type: z.enum(['issue', 'pr']).optional(),
    prRepo: SlugRepo.nullable().optional(),
    clientWriteId: ClientWriteId.optional()
  })
)

export const ChangeIssueComment = lazyZodSchema(() =>
  RepoWithGitHubAccountExpectation.extend({
    ownerRepo: SlugRepo,
    number: z.number().int().positive(),
    commentId: z.number().int().positive(),
    baseBody: z.string(),
    clientWriteId: ClientWriteId.optional(),
    change: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('edit'), body: z.string().refine((body) => !!body.trim()) }),
      z.object({ kind: z.literal('delete') })
    ])
  })
)
export type ChangeIssueComment = z.infer<typeof ChangeIssueComment>
