import { z } from 'zod'
import { QUIBO_KEPT_ENVIRONMENTS } from '../../quibo/organisation-secrets'
import { QUIBO_INVITE_ROLES } from '../../quibo/invite-member'
import { STANDING_ROLES } from '../../quibo/standing-roles'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const QuiboGetOrgSnapshotParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1)
  })
)

export const QUIBO_MAX_ANSWER_CHARS = 4_000

export const QuiboDecideApprovalParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    approvalId: z.string().min(1),
    decision: z.enum(['approved', 'rejected']),
    note: z.string().optional()
  })
)

export const QuiboCancelTicketParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1)
  })
)

/** What the person started from, so an edit never covers someone else's. */
const textEdit = (to: z.ZodString) => z.object({ from: z.string(), to })

export const QuiboEditTicketParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1),
    /** Only the changed texts are sent. */
    title: textEdit(z.string().trim().min(1).max(300)).optional(),
    body: textEdit(z.string().max(20_000)).optional()
  })
)

export const QuiboLaunchTicketParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1)
  })
)

export const QuiboAnswerTicketParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1),
    text: z.string().trim().min(1).max(QUIBO_MAX_ANSWER_CHARS)
  })
)

export const QuiboCreateTicketParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    projectId: z.string().min(1),
    title: z.string().trim().min(1).max(300),
    body: z.string().max(20_000),
    /** Makes it an internal ticket for this standing agent. */
    internalFor: z.enum(STANDING_ROLES).optional(),
    /** Without one, a single agent run does the whole ticket. */
    workflowName: z.string().min(1).max(200).optional()
  })
)

export const QuiboInviteMemberParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    name: z.string().trim().min(1).max(200),
    role: z.enum(QUIBO_INVITE_ROLES),
    /** Of a member already added: replaces their code instead of adding them. */
    memberId: z.string().min(1).optional()
  })
)

export const QuiboListOwnPullRequestsParams = lazyZodSchema(() =>
  z.object({
    /** `host/owner/name`. */
    repository: z
      .string()
      .max(300)
      .regex(/^[a-z\d][a-z\d.-]*\/[\w.-]+\/[\w.-]+$/i),
    query: z.enum(['is:pr', 'is:pr is:open', 'is:pr is:merged']),
    limit: z.number().int().min(1).max(100),
    noCache: z.boolean().optional(),
    /** The GitHub CLI login that the repository is set to use. */
    ghAccount: z.object({ host: z.string().min(1), user: z.string().min(1) }).optional()
  })
)

export const QuiboGetGithubRepositoryFactsParams = lazyZodSchema(() =>
  z.object({
    /** `owner/name` on github.com. */
    repository: z
      .string()
      .max(200)
      .regex(/^[\w.-]+\/[\w.-]+$/),
    /** The GitHub CLI login that the repository is set to use. */
    ghAccount: z.object({ host: z.literal('github.com'), user: z.string().min(1) }).optional()
  })
)

/** For `quibo.getUsage` and `quibo.getEvals`. */
export const QuiboGetUsageParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    /** Compared with when a session ended or a ticket was done; everything when omitted. */
    from: z.iso.datetime().optional()
  })
)

export const QuiboStartEvaluationParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1)
  })
)

export const QuiboGetRepeatedFailuresParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1)
  })
)

export const QuiboGetOrgDirectoryParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1)
  })
)

export const QuiboGetTicketStepsParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1),
    workflowName: z.string().min(1)
  })
)

export const QuiboGetTicketCommentsParams = lazyZodSchema(() =>
  z.object({ orgName: z.string().min(1), ticketId: z.string().min(1) })
)

export const QuiboGetAgentSecretSwitchParams = lazyZodSchema(() =>
  z.object({ orgName: z.string().min(1) })
)

export const QuiboSetAgentSecretSwitchParams = lazyZodSchema(() =>
  z.object({ orgName: z.string().min(1), enabled: z.boolean() })
)

/** An id only: what it stands for is asked of the organisation's own engine. */
export const QuiboRunBrokeredParams = lazyZodSchema(() => z.object({ id: z.uuid() }))

export const QuiboGetAutoStartParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1)
  })
)

export const QuiboSetAutoStartParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    enabled: z.boolean()
  })
)

export const QuiboGetRunAgentsParams = QuiboGetAutoStartParams
export const QuiboSetRunAgentsParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    enabled: z.boolean(),
    /** Of the computer's user: checked by the system, never kept. */
    password: z.string().min(1).max(1024)
  })
)

/** Without `app`, the organisation's own secret. Development secrets are Orca's `project.*` ones. */
export const QuiboDeleteSecretParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    app: z
      .object({ projectId: z.string().min(1), environment: z.enum(QUIBO_KEPT_ENVIRONMENTS) })
      .optional(),
    name: z.string().trim().min(1).max(200)
  })
)

export const QuiboListSecretsParams = lazyZodSchema(() =>
  z.object({ orgName: z.string().min(1), projectId: z.string().min(1).optional() })
)

export const QuiboSetSecretParams = lazyZodSchema(() =>
  QuiboDeleteSecretParams.extend({
    // An environment variable cannot hold a NUL.
    value: z
      .string()
      .min(1)
      .max(32_000)
      .refine((value) => !value.includes('\0'), 'Invalid secret value')
  })
)

export type QuiboGetOrgSnapshotArgs = z.infer<typeof QuiboGetOrgSnapshotParams>
export type QuiboDecideApprovalArgs = z.infer<typeof QuiboDecideApprovalParams>
export type QuiboCreateTicketArgs = z.infer<typeof QuiboCreateTicketParams>
export type QuiboEditTicketArgs = z.infer<typeof QuiboEditTicketParams>
export type QuiboInviteMemberArgs = z.infer<typeof QuiboInviteMemberParams>
export type QuiboGetGithubRepositoryFactsArgs = z.infer<typeof QuiboGetGithubRepositoryFactsParams>
export type QuiboListOwnPullRequestsArgs = z.infer<typeof QuiboListOwnPullRequestsParams>
export type QuiboAnswerTicketArgs = z.infer<typeof QuiboAnswerTicketParams>
export type QuiboLaunchTicketArgs = z.infer<typeof QuiboLaunchTicketParams>
export type QuiboStartEvaluationArgs = z.infer<typeof QuiboStartEvaluationParams>
export type QuiboGetTicketStepsArgs = z.infer<typeof QuiboGetTicketStepsParams>
export type QuiboGetTicketCommentsArgs = z.infer<typeof QuiboGetTicketCommentsParams>
export type QuiboGetUsageArgs = z.infer<typeof QuiboGetUsageParams>

const ticketRef = () => ({ orgName: z.string().min(1), ticketId: z.string().min(1) })
const changeSource = () => ({
  /** The ticket's open workspace on this computer. */
  workspaceId: z.string().min(1).nullable(),
  prUrl: z.string().max(500).nullable()
})

export const QuiboGetTicketChangesParams = lazyZodSchema(() => z.object(changeSource()))
export const QuiboGetTicketDiagramsParams = lazyZodSchema(() => z.object(ticketRef()))
export const QuiboMakeTicketDiagramsParams = lazyZodSchema(() =>
  z.object({ ...ticketRef(), ...changeSource(), title: z.string().max(1000) })
)
export const QuiboPostTicketDiagramsParams = lazyZodSchema(() =>
  z.object({ ...ticketRef(), prUrl: z.string().min(1).max(500) })
)

export type QuiboGetTicketChangesArgs = z.infer<typeof QuiboGetTicketChangesParams>
export type QuiboGetTicketDiagramsArgs = z.infer<typeof QuiboGetTicketDiagramsParams>
export type QuiboMakeTicketDiagramsArgs = z.infer<typeof QuiboMakeTicketDiagramsParams>
export type QuiboPostTicketDiagramsArgs = z.infer<typeof QuiboPostTicketDiagramsParams>
