import { z } from 'zod'
import { parseGitHubIssueOrPRLink } from '../github/repositories/links'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Added and removed are null for a binary file, or when the count is not known. */
export const QuiboChangedFileSchema = lazyZodSchema(() =>
  z.object({
    path: z.string(),
    added: z.number().nullable(),
    removed: z.number().nullable()
  })
)

export const QuiboTicketChangesSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      source: z.enum(['workspace', 'pull-request']),
      base: z.string(),
      headOid: z.string(),
      files: z.array(QuiboChangedFileSchema)
    }),
    z.object({
      status: z.literal('nothing-to-compare'),
      reason: z.enum(['no-git', 'no-branch', 'no-base'])
    }),
    z.object({ status: z.literal('needs-update') }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

export const QuiboTicketDiagramsSchema = lazyZodSchema(() =>
  z.object({
    headOid: z.string(),
    base: z.string(),
    createdAt: z.string(),
    agentLabel: z.string().nullable(),
    /** The agent saw only part of a diff too large to send whole. */
    partial: z.boolean(),
    /** Kept so a posted comment describes one commit throughout. */
    files: z.array(QuiboChangedFileSchema),
    sequence: z.string(),
    beforeAfter: z.string()
  })
)

export const QuiboTicketDiagramsStateSchema = lazyZodSchema(() =>
  z.object({
    run: z.discriminatedUnion('state', [
      z.object({ state: z.literal('idle') }),
      z.object({ state: z.literal('running'), startedAt: z.string() }),
      z.object({ state: z.literal('failed'), error: z.string() })
    ]),
    diagrams: QuiboTicketDiagramsSchema.nullable()
  })
)

export const QuiboPostDiagramsResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), url: z.string(), updated: z.boolean() }),
    z.object({ ok: z.literal(false), error: z.string() })
  ])
)

export type QuiboChangedFile = z.infer<typeof QuiboChangedFileSchema>
export type QuiboTicketChanges = z.infer<typeof QuiboTicketChangesSchema>
export type QuiboTicketDiagrams = z.infer<typeof QuiboTicketDiagramsSchema>
export type QuiboTicketDiagramsState = z.infer<typeof QuiboTicketDiagramsStateSchema>
export type QuiboPostDiagramsResult = z.infer<typeof QuiboPostDiagramsResultSchema>

export type QuiboPullRequestRef = { owner: string; repo: string; number: number }

/** A github.com pull request, or null: no other host is read or posted to. */
export function parseQuiboPullRequestUrl(
  url: string | null | undefined
): QuiboPullRequestRef | null {
  const link = url?.startsWith('https://') ? parseGitHubIssueOrPRLink(url) : null
  if (link?.type !== 'pr' || link.slug.host !== 'github.com') {
    return null
  }
  const { owner, repo } = link.slug
  return [owner, repo].every((part) => /^[\w.-]+$/.test(part) && !/^\.+$/.test(part))
    ? { owner, repo, number: link.number }
    : null
}
