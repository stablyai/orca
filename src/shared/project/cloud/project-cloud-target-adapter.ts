import type { Project, ProjectMember, ProjectSecretDeclaration } from '../project-types'
import type { ProjectCloudMachineSize, ProjectCloudTarget } from './project-cloud-target-types'

export type LegacyCloudEnvironmentInput = {
  id: string
  name: string
  repos: readonly {
    url: string
    name?: string
    defaultBranch?: string
  }[]
  installScript?: string
  envVarNames?: readonly string[]
  machineSize?: ProjectCloudMachineSize
  activeBuildId?: string
  githubInstallationId?: string
}

export type LegacyCloudApiProjectInput = {
  id: string
  name: string
  repoUrl: string
  defaultRef?: string
  machineSize?: ProjectCloudMachineSize
  region?: string
  buildId?: string
}

function repoNameFromUrl(url: string): string {
  const cleaned = url.replace(/\/+$/, '').replace(/\.git$/i, '')
  const last = cleaned.split('/').pop()
  return last || 'repo'
}

/** Losslessly collapse a legacy Cloud environment and/or CloudApiProject into one unified Project. */
export function unifyLegacyCloudProject(args: {
  environment?: LegacyCloudEnvironmentInput
  apiProject?: LegacyCloudApiProjectInput
  now?: number
}): Project {
  const now = args.now ?? Date.now()
  const env = args.environment
  const api = args.apiProject
  const members: ProjectMember[] = []
  const seenUrls = new Set<string>()

  for (const repo of env?.repos ?? []) {
    const normalizedUrl = repo.url.trim()
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) {
      continue
    }
    seenUrls.add(normalizedUrl)
    const displayName = repo.name?.trim() || repoNameFromUrl(normalizedUrl)
    members.push({
      id: `cloud_mem_${members.length + 1}`,
      displayName,
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: normalizedUrl,
        remoteName: 'origin',
        remoteUrl: normalizedUrl
      },
      ...(repo.defaultBranch ? { defaultBaseBranch: repo.defaultBranch } : {})
    })
  }

  if (api?.repoUrl.trim() && !seenUrls.has(api.repoUrl.trim())) {
    const url = api.repoUrl.trim()
    seenUrls.add(url)
    members.push({
      id: `cloud_mem_${members.length + 1}`,
      displayName: repoNameFromUrl(url),
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: url,
        remoteName: 'origin',
        remoteUrl: url
      },
      ...(api.defaultRef ? { defaultBaseBranch: api.defaultRef } : {})
    })
  }

  const secretDeclarations: ProjectSecretDeclaration[] = [
    ...new Set((env?.envVarNames ?? []).map((name) => name.trim()).filter(Boolean))
  ].map((name) => ({ name, required: true, stage: 'both' }))

  const cloudTarget: ProjectCloudTarget = {
    machineSize: api?.machineSize ?? env?.machineSize ?? 'standard',
    ...(api?.region ? { region: api.region } : {}),
    ...(api?.buildId || env?.activeBuildId
      ? { activeBuildId: api?.buildId ?? env?.activeBuildId }
      : {}),
    ...(env?.githubInstallationId ? { githubInstallationId: env.githubInstallationId } : {}),
    secretProviderMode: 'hybrid',
    ...(env?.installScript?.trim() ? { installScriptOverride: env.installScript.trim() } : {})
  }

  return {
    id: api?.id ?? env?.id ?? `proj_cloud_${now}`,
    displayName: api?.name ?? env?.name ?? 'Cloud Project',
    badgeColor: '#64748b',
    isStandalone: true,
    members,
    config: secretDeclarations.length > 0 ? { secretDeclarations } : {},
    cloudTarget,
    configUpdatedAt: now,
    sourceRepoIds: [],
    createdAt: now,
    updatedAt: now
  }
}

/** Resolve the strict, fail-closed execution policy for a Cloud Bot bound to a Project.
 * Excludes ambient org/personal secrets; only explicitly granted declared secret names pass. */
export function resolveCloudBotProjectPolicy(args: {
  project: Project
  botSecretGrants?: readonly string[]
}): {
  primaryRepos: readonly ProjectMember[]
  allowedSecretNames: readonly string[]
  activeBuildId?: string
  machineSize: ProjectCloudMachineSize
} {
  const members = args.project.members ?? []
  const declared = new Set((args.project.config?.secretDeclarations ?? []).map((decl) => decl.name))
  const allowedSecretNames = [
    ...new Set((args.botSecretGrants ?? []).filter((name) => declared.has(name)))
  ]
  return {
    primaryRepos: members.filter((m) => m.kind === 'git'),
    allowedSecretNames,
    ...(args.project.cloudTarget?.activeBuildId
      ? { activeBuildId: args.project.cloudTarget.activeBuildId }
      : {}),
    machineSize: args.project.cloudTarget?.machineSize ?? 'standard'
  }
}

/** Resolve snapshot build policy: only `build` and `both` stage secrets may enter image/snapshot builds. */
export function resolveCloudSnapshotBuildPolicy(args: { project: Project }): {
  initializeScript: string | null
  allowedBuildSecretNames: readonly string[]
  primaryRepos: readonly ProjectMember[]
} {
  const declarations = args.project.config?.secretDeclarations ?? []
  const allowedBuildSecretNames = declarations
    .filter((decl) => decl.stage === 'build' || decl.stage === 'both')
    .map((decl) => decl.name)
  const initializeScript = args.project.cloudTarget?.installScriptOverride?.trim() || null
  const primaryRepos = (args.project.members ?? []).filter((m) => m.kind === 'git')
  return { initializeScript, allowedBuildSecretNames, primaryRepos }
}
