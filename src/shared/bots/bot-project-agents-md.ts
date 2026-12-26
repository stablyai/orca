import * as z from 'zod'
import { shouldPreTrustAgentWorkspace } from '../agent-launch/permissions/agent-workspace-trust-decision'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../project/project-types'
import type { Repo } from '../repository/repo-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const bindingSchema = () =>
  z.object({
    projectId: z.string().min(1).max(256),
    repoId: z.string().min(1),
    path: z.string().min(1),
    addedAt: z.number()
  })

// Only the host supplies checkoutId. Strip any caller-supplied identity at the request boundary.
export const BotProjectAgentsMdSchema = lazyZodSchema(() =>
  z.union([z.literal(false), bindingSchema()])
)

// Optimistic settings edits can lack an identity. Never restore such a grant from a profile.
export const BotProjectAgentsMdGrantSchema = lazyZodSchema(() =>
  z.union([
    z.literal(false),
    bindingSchema()
      .extend({
        checkoutId: z
          .string()
          .max(128)
          .regex(/^(?:linux1-\d+-\d+-\d+|mac1-\d+-\d+-\d+-\d+|win1-[0-9a-f]{64})$/)
          .optional()
      })
      .refine((grant) => !!grant.checkoutId)
  ])
)

export type AgentsMdCheckoutStatus = 'available' | 'approved' | 'stale' | 'unavailable'

type Choice = z.infer<typeof BotProjectAgentsMdSchema>

export function agentsMdBinding(projectId: string, repo: Repo) {
  return { projectId, repoId: repo.id, path: repo.path, addedAt: repo.addedAt }
}

export function matchesAgentsMdBinding(
  choice: Choice | undefined,
  binding: Choice | undefined
): boolean {
  return (
    !!choice &&
    !!binding &&
    choice.projectId === binding.projectId &&
    choice.repoId === binding.repoId &&
    choice.path === binding.path &&
    choice.addedAt === binding.addedAt
  )
}

// Resolve every catalog reference, including unavailable members and conflicting host setups.
export function agentsMdEligibility(
  projectId: string,
  projects: readonly Project[],
  repos: readonly Repo[],
  setups: readonly ProjectHostSetup[],
  trustEnabled: boolean | undefined
): Repo | 'checkout' | 'trust' {
  const matches = projects.filter((row) => row.id === projectId)
  const [project] = matches
  if (matches.length !== 1 || !project || project.kind === 'folder') {
    return 'checkout'
  }
  const members = project.members ?? []
  const hosts = setups.filter((setup) => setup.projectId === projectId)
  const id = project.sourceRepoIds?.[0] ?? members[0]?.repoId ?? hosts[0]?.repoId
  const candidates = repos.filter((row) => row.id === id)
  const [repo] = candidates
  if (
    candidates.length !== 1 ||
    !repo ||
    repo.kind === 'folder' ||
    !isRepoOnCatalogHost(repo) ||
    !/^(?:\/(?![\\/])|[A-Za-z]:[\\/])/.test(repo.path) ||
    repo.path
      .split(repo.path.startsWith('/') ? '/' : /[\\/]/)
      .some((part) => part === '.' || part === '..') ||
    project.sourceRepoIds?.some((source) => source !== id) ||
    members.length > 1 ||
    members.some(
      (member) =>
        member.kind !== 'git' ||
        member.repoId !== id ||
        (member.sourceHostId && member.sourceHostId !== LOCAL_EXECUTION_HOST_ID) ||
        (member.sourcePath && member.sourcePath !== repo.path)
    ) ||
    hosts.some(
      (setup) =>
        setup.repoId !== id ||
        setup.hostId !== LOCAL_EXECUTION_HOST_ID ||
        !isRepoOnCatalogHost(setup) ||
        setup.runtimeOwnerEnvironmentId ||
        setup.kind === 'folder' ||
        setup.setupState !== 'ready' ||
        setup.path !== repo.path
    )
  ) {
    return 'checkout'
  }
  return shouldPreTrustAgentWorkspace(trustEnabled, repo.agentWorkspaceTrust) ? repo : 'trust'
}
