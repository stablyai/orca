import type { PersistedTrustedOrcaHooks } from '../workspace-setup/orca-yaml-hook-types'

export function pipelineApproval(
  trust: PersistedTrustedOrcaHooks | undefined,
  repoId: string,
  pipelineId: string,
  hash: string
): { approved: boolean; fullAccess: boolean } {
  const entry = trust?.[repoId]?.pipeline?.[pipelineId]
  return {
    approved: entry?.contentHash === hash,
    fullAccess: entry?.contentHash === hash && entry.fullAccessHash === hash
  }
}

export function withPipelineApproved(
  trust: PersistedTrustedOrcaHooks,
  repoId: string,
  pipelineId: string,
  hash: string,
  fullAccess: boolean
): PersistedTrustedOrcaHooks {
  const repo = trust[repoId]
  return {
    ...trust,
    [repoId]: {
      ...repo,
      pipeline: {
        ...repo?.pipeline,
        [pipelineId]: {
          contentHash: hash,
          approvedAt: Date.now(),
          ...(fullAccess ? { fullAccessHash: hash } : {})
        }
      }
    }
  }
}
