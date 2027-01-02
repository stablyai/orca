// What the cloud does in Linear for a bot no account is connected for: POST `${bots}/<id>/linear/work`.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

type NewIssue = {
  title: string
  body?: string
  state?: string
  assignee?: string
  labels?: string[]
  priority?: number
  writeId: string
}

export type LinearOwnNameWork =
  | { op: 'issue'; issue: string; comments?: true }
  | { op: 'search'; query?: string; team?: string; limit: number; after?: string }
  | { op: 'teams' }
  // `writeId`: the id Linear keeps it under, so the same one sent again makes no second.
  | { op: 'comment'; issue: string; body: string; writeId: string; replyTo?: string }
  | ({ op: 'create'; team: string } & NewIssue)
  // An operation of its own: an older cloud refuses it, where it would drop an unknown `parent` of a
  // create and make a top-level issue. Without a team, the parent's.
  | ({ op: 'create_sub_issue'; parent: string; team?: string } & NewIssue)
  | {
      op: 'set'
      issue: string
      state?: string
      /** Null: nobody. */
      assignee?: string | null
      addLabels?: string[]
      removeLabels?: string[]
    }

/** As many comments as an issue is read with, the newest. */
export const LINEAR_OWN_NAME_COMMENTS_MAX = 100

const Team = lazyZodSchema(() => z.object({ id: z.string(), key: z.string(), name: z.string() }))
const Issue = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    identifier: z.string(),
    title: z.string(),
    url: z.string(),
    description: z.string().nullish(),
    priority: z.number().nullish(),
    dueDate: z.string().nullish(),
    updatedAt: z.string(),
    state: z.object({ id: z.string(), name: z.string(), type: z.string() }),
    team: Team,
    assignee: z.object({ id: z.string(), displayName: z.string() }).nullish(),
    labels: z.array(z.object({ id: z.string(), name: z.string() }))
  })
)

export const LinearOwnNameIssue = lazyZodSchema(() =>
  z.object({
    issue: Issue,
    comments: z
      .array(
        z.object({
          id: z.string(),
          body: z.string(),
          createdAt: z.string(),
          parentId: z.string().nullable(),
          author: z.string().nullable()
        })
      )
      .optional(),
    olderComments: z.boolean().optional()
  })
)
export const LinearOwnNameSubIssue = lazyZodSchema(() =>
  z.object({ issue: Issue, parent: z.object({ id: z.string(), identifier: z.string() }) })
)
export const LinearOwnNameIssues = lazyZodSchema(() =>
  // `next`: the `after` of the page that follows.
  z.object({ issues: z.array(Issue), more: z.boolean(), next: z.string().optional() })
)
export const LinearOwnNameComment = lazyZodSchema(() =>
  z.object({ issue: Issue, comment: z.object({ id: z.string(), url: z.string() }) })
)
export const LinearOwnNameChange = lazyZodSchema(() => z.object({ before: Issue, issue: Issue }))
export const LinearOwnNameTeams = lazyZodSchema(() => z.object({ teams: z.array(Team) }))

/** `result`: as the work's own schema reads it. */
export const LinearOwnNameAnswer = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), result: z.unknown() }),
    z.object({ ok: z.literal(false), refusal: z.string(), message: z.string() })
  ])
)
