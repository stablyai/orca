import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const GITHUB_REPO = /^[\w.-]+\/[\w.-]+$/
const SESSION_ID = /^session_[A-Za-z0-9]{8,64}$/
const SESSION_LINK = String.raw`https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]{8,64})(?![\w-])`

export function isCloudSessionId(value: string): boolean {
  return SESSION_ID.test(value)
}

/** Built from the checked id, so a stored or received link is never opened. */
export function cloudSessionUrl(id: string): string | null {
  return isCloudSessionId(id) ? `https://claude.ai/code/${id}` : null
}

/** Safe unquoted in every shell: a valid id has only letters, digits and `_`. */
export function teleportCommand(id: string): string | null {
  return isCloudSessionId(id) ? `claude --teleport ${id}` : null
}

function stripTerminalCodes(output: string): string {
  return (
    output
      // oxlint-disable-next-line no-control-regex -- terminal title and hyperlink sequences
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
      // oxlint-disable-next-line no-control-regex -- colour and cursor sequences
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  )
}

/** Reads the session `claude --cloud` started. Only its `View:` line counts: the prompt may quote other links. */
export function parseCloudLaunchOutput(output: string): { id: string; url: string } | null {
  const views = [
    ...stripTerminalCodes(output).matchAll(new RegExp(`\\bView:[^\\r\\n]*?${SESSION_LINK}`, 'g'))
  ]
  const id = views.at(-1)?.[1]
  const url = id && cloudSessionUrl(id)
  return id && url ? { id, url } : null
}

/** The sessions named by the `Claude-Session:` trailers that Claude cloud adds to its commits. */
export function cloudSessionIdsInCommit(message: string): string[] {
  return [
    ...message.matchAll(new RegExp(`^Claude-Session:[ \\t]*${SESSION_LINK}[ \\t]*\\r?$`, 'gm'))
  ].map((match) => match[1])
}

export const QuiboCloudSessionStatusSchema = lazyZodSchema(() =>
  z.enum(['unknown', 'branch', 'draft', 'open', 'merged', 'closed'])
)

/** Null is unknown. */
const CloudPullRequestSchema = lazyZodSchema(() =>
  z.object({
    ci: z.enum(['passing', 'failing', 'pending']).nullable().catch(null),
    review: z.enum(['approved', 'changes', 'pending', 'none']).nullable().catch(null),
    /** 0 when its last commit has none; otherwise not counted. */
    checks: z.number().int().nonnegative().nullable().catch(null)
  })
)

export const QuiboCloudSessionSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().refine(isCloudSessionId),
    ticket: z.string().nullable(),
    projectPath: z.string(),
    /** `owner/name` on GitHub; null without a GitHub remote. Older hosts do not send it. */
    repo: z.string().regex(GITHUB_REPO).nullish().catch(null),
    recordedAt: z.string(),
    // A newer host may send a status this version does not know.
    status: QuiboCloudSessionStatusSchema.catch('unknown'),
    branch: z.string().nullable(),
    prNumber: z.number().int().positive().nullable(),
    /** Read once the pull request is known. Older hosts do not send it. */
    pullRequest: CloudPullRequestSchema.optional().catch(undefined)
  })
)

export type QuiboCloudSessionStatus = z.infer<typeof QuiboCloudSessionStatusSchema>
export type QuiboCloudSession = z.infer<typeof QuiboCloudSessionSchema>
