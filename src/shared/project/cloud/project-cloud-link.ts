// A desktop Project on Orca Cloud (projects on Orca Cloud, D1-D4/D13): `cloudTarget` links it to one
// Cloud project, and the desktop mirrors its repos, plain variables and declared secret names there.
// Pure, so main's sync and the settings view agree on what "in sync" means.
import { normalizeGitRemoteUrl } from '../../git/remotes/git-remote-identity'
import { cloudSecretKind, cloudSecretNameError } from '../../cloud-secrets/cloud-secret-rules'
import type {
  CloudProjectRepoInput,
  CloudProjectSecretDeclaration,
  CloudProjectUpdateInput,
  CloudProjectView
} from '../../hosted-sandbox/cloud-project-wire'
import type { Repo } from '../../repository/repo-types'
import type { Project, ProjectConfig, ProjectSecretDeclaration } from '../project-types'
import type { ProjectCloudTarget } from './project-cloud-target-types'

/** Why a project can't run on Orca Cloud yet. Multi-repo waits for P3 (every repo cloned on boot). */
export type OrcaCloudProjectRefusal = 'multi_repo' | 'no_github_repo'

export type CloudProjectRepo = CloudProjectRepoInput & { url: string; fullName: string }

export type DesiredCloudProject = {
  repos: CloudProjectRepo[]
  envVars: Record<string, string>
  secrets: CloudProjectSecretDeclaration[]
  /** Desktop variables Orca Cloud refuses (reserved, agent keys, also declared as a secret); they stay local. */
  localOnlyNames: string[]
}

type RepoLookup = readonly Pick<Repo, 'id' | 'gitRemoteIdentity'>[]

export function orcaCloudProjectIdOf(
  project: Pick<Project, 'cloudTarget'> | null | undefined
): string | null {
  const target = project?.cloudTarget
  return target?.kind === 'orca-cloud' && target.projectId ? target.projectId : null
}

function gitHubRepo(
  remoteUrl: string | undefined,
  defaultBranch?: string
): CloudProjectRepo | null {
  const normalized = remoteUrl ? normalizeGitRemoteUrl(remoteUrl) : null
  if (!normalized?.toLowerCase().startsWith('github.com/')) {
    return null
  }
  const [owner, name] = normalized.slice('github.com/'.length).split('/')
  if (!owner || !name) {
    return null
  }
  return {
    url: `https://github.com/${owner}/${name}`,
    fullName: `${owner}/${name}`.toLowerCase(),
    ...(defaultBranch ? { defaultBranch } : {})
  }
}

function cloudRepoKey(repo: { url: string; fullName?: string | null }): string | null {
  return repo.fullName?.toLowerCase() ?? gitHubRepo(repo.url)?.fullName ?? null
}

/** The project's GitHub repositories, or why Orca Cloud refuses it. The one multi-repo check for Cloud. */
export function orcaCloudProjectRepos(
  project: Pick<Project, 'members' | 'sourceRepoIds'>,
  repos: RepoLookup
): { ok: true; repos: CloudProjectRepo[] } | { ok: false; refusal: OrcaCloudProjectRefusal } {
  const remoteOf = (repoId: string | undefined): string | undefined =>
    repoId ? repos.find((repo) => repo.id === repoId)?.gitRemoteIdentity?.remoteUrl : undefined
  const gitMembers = (project.members ?? []).filter((member) => member.kind === 'git')
  const found =
    gitMembers.length > 0
      ? gitMembers.map((member) => {
          const identity = member.providerIdentity
          const fromProvider =
            identity?.provider === 'github' && !identity.host
              ? `https://github.com/${identity.owner}/${identity.repo}`
              : undefined
          return gitHubRepo(
            member.gitRemoteIdentity?.remoteUrl ?? remoteOf(member.repoId) ?? fromProvider,
            member.defaultBaseBranch
          )
        })
      : project.sourceRepoIds.map((repoId) => gitHubRepo(remoteOf(repoId)))
  const unique = new Map<string, CloudProjectRepo | null>()
  found.forEach((repo, index) => unique.set(repo?.fullName ?? `#${index}`, repo))
  if (unique.size > 1) {
    return { ok: false, refusal: 'multi_repo' }
  }
  const only = [...unique.values()][0]
  return only ? { ok: true, repos: [only] } : { ok: false, refusal: 'no_github_repo' }
}

/** Names Cloud refuses for a plain variable: invalid or reserved names and agent keys (secrets only). */
function cloudRefusesEnvVar(name: string): boolean {
  return cloudSecretNameError(name) !== null || cloudSecretKind(name) === 'agent_key'
}

/** Declarations as Cloud stores them: `{name, stage}` only (description and required stay local). */
export function cloudSecretDeclarations(
  declarations: readonly ProjectSecretDeclaration[] | undefined
): CloudProjectSecretDeclaration[] {
  const byName = new Map<string, CloudProjectSecretDeclaration>()
  for (const declaration of declarations ?? []) {
    const name = declaration.name.trim()
    if (name && !byName.has(name) && cloudSecretNameError(name) === null) {
      byName.set(name, { name, stage: declaration.stage ?? 'runtime' })
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function desiredCloudProject(
  project: Pick<Project, 'members' | 'sourceRepoIds' | 'config'>,
  repos: RepoLookup
): { ok: true; desired: DesiredCloudProject } | { ok: false; refusal: OrcaCloudProjectRefusal } {
  const resolved = orcaCloudProjectRepos(project, repos)
  if (!resolved.ok) {
    return resolved
  }
  const secrets = cloudSecretDeclarations(project.config?.secretDeclarations)
  const secretNames = new Set(secrets.map((secret) => secret.name))
  const envVars: Record<string, string> = {}
  const localOnlyNames: string[] = []
  for (const [name, value] of Object.entries(project.config?.envVars ?? {})) {
    if (cloudRefusesEnvVar(name) || secretNames.has(name) || value.includes('\0')) {
      localOnlyNames.push(name)
    } else {
      envVars[name] = value
    }
  }
  return {
    ok: true,
    desired: { repos: resolved.repos, envVars, secrets, localOnlyNames: localOnlyNames.sort() }
  }
}

function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => b[key] === a[key])
}

/** The PATCH that makes `remote` match the desktop, or null when it already does. */
export function cloudProjectPatch(
  desired: DesiredCloudProject,
  remote: Pick<CloudProjectView, 'repos' | 'envVars' | 'secrets' | 'revision'>
): CloudProjectUpdateInput | null {
  const patch: CloudProjectUpdateInput = {}
  const remoteBranch = new Map(
    remote.repos.map((repo) => [cloudRepoKey(repo), repo.defaultBranch ?? null])
  )
  const reposMatch =
    remote.repos.length === desired.repos.length &&
    desired.repos.every(
      (repo, index) =>
        cloudRepoKey(remote.repos[index]!) === repo.fullName &&
        (!repo.defaultBranch || remoteBranch.get(repo.fullName) === repo.defaultBranch)
    )
  if (!reposMatch) {
    // A branch the desktop doesn't set keeps the one Cloud has.
    patch.repos = desired.repos.map((repo) => ({
      url: repo.url,
      defaultBranch: repo.defaultBranch ?? remoteBranch.get(repo.fullName) ?? null
    }))
  }
  if (!sameRecord(desired.envVars, remote.envVars)) {
    patch.envVars = desired.envVars
  }
  const remoteStages = new Map(remote.secrets.map((secret) => [secret.name, secret.stage]))
  if (
    remote.secrets.length !== desired.secrets.length ||
    desired.secrets.some((secret) => remoteStages.get(secret.name) !== secret.stage)
  ) {
    patch.secrets = desired.secrets
  }
  if (Object.keys(patch).length === 0) {
    return null
  }
  return remote.revision > 0 ? { ...patch, expectedRevision: remote.revision } : patch
}

/** An existing Cloud project (every environment is one) for the same single repository, best first. */
export function findLinkableCloudProject(
  projects: readonly CloudProjectView[],
  repo: Pick<CloudProjectRepo, 'fullName'>,
  displayName: string
): CloudProjectView | null {
  const wantedName = displayName.trim().toLowerCase()
  const score = (project: CloudProjectView): number =>
    (project.name.trim().toLowerCase() === wantedName ? 2 : 0) + (project.automatic ? 0 : 1)
  return (
    projects
      .filter(
        (project) => project.repos.length === 1 && cloudRepoKey(project.repos[0]!) === repo.fullName
      )
      .sort((a, b) => score(b) - score(a) || b.updatedAt - a.updatedAt)[0] ?? null
  )
}

/**
 * Linking to a Cloud project that already holds variables or declared names: the desktop takes in
 * what it lacks once, so the first sync never drops them. The desktop wins on every shared name.
 */
export function adoptCloudProjectConfig(
  config: ProjectConfig | undefined,
  remote: Pick<CloudProjectView, 'envVars' | 'secrets'>
): ProjectConfig | null {
  const envVars = { ...config?.envVars }
  const declarations = [...(config?.secretDeclarations ?? [])]
  const declared = new Set(declarations.map((declaration) => declaration.name))
  let changed = false
  for (const secret of remote.secrets) {
    if (!declared.has(secret.name) && !Object.hasOwn(envVars, secret.name)) {
      declarations.push({ name: secret.name, stage: secret.stage })
      declared.add(secret.name)
      changed = true
    }
  }
  for (const [name, value] of Object.entries(remote.envVars)) {
    if (!Object.hasOwn(envVars, name) && !declared.has(name)) {
      envVars[name] = value
      changed = true
    }
  }
  return changed ? { ...config, envVars, secretDeclarations: declarations } : null
}

export type CloudSyncedNames = NonNullable<ProjectCloudTarget['syncedNames']>

/** What a successful sync leaves in Orca Cloud, by name: the base for the next sync's removals. */
export function syncedNamesOf(desired: DesiredCloudProject): CloudSyncedNames {
  return {
    envVars: Object.keys(desired.envVars).sort(),
    secrets: desired.secrets.map((secret) => secret.name).sort()
  }
}

/**
 * A three-way sync over names. Remote names this desktop never synced (another admin added them)
 * join the desktop config first; names it synced and has since removed are dropped by the PATCH.
 * The desktop wins on every name it holds.
 */
export function planCloudProjectSync(
  project: Pick<Project, 'members' | 'sourceRepoIds' | 'config' | 'cloudTarget'>,
  repos: RepoLookup,
  remote: Pick<CloudProjectView, 'repos' | 'envVars' | 'secrets' | 'revision'>
):
  | {
      ok: true
      adopted: ProjectConfig | null
      desired: DesiredCloudProject
      patch: CloudProjectUpdateInput | null
    }
  | { ok: false; refusal: OrcaCloudProjectRefusal } {
  const synced = new Set([
    ...(project.cloudTarget?.syncedNames?.envVars ?? []),
    ...(project.cloudTarget?.syncedNames?.secrets ?? [])
  ])
  const adopted = adoptCloudProjectConfig(project.config, {
    envVars: Object.fromEntries(
      Object.entries(remote.envVars).filter(([name]) => !synced.has(name))
    ),
    secrets: remote.secrets.filter((secret) => !synced.has(secret.name))
  })
  const resolved = desiredCloudProject({ ...project, config: adopted ?? project.config }, repos)
  if (!resolved.ok) {
    return resolved
  }
  return {
    ok: true,
    adopted,
    desired: resolved.desired,
    patch: cloudProjectPatch(resolved.desired, remote)
  }
}

export function withOrcaCloudLink(
  target: ProjectCloudTarget | undefined,
  remote: Pick<CloudProjectView, 'id' | 'machineSize'>
): ProjectCloudTarget {
  return {
    // A new link starts with no sync history.
    ...(target ? withoutOrcaCloudLink(target) : {}),
    kind: 'orca-cloud',
    projectId: remote.id,
    machineSize: remote.machineSize,
    // Orca Cloud holds the values itself; external vaults aren't on Cloud yet (D10).
    secretProviderMode: target?.secretProviderMode ?? 'cloud-vault'
  }
}

export function withoutOrcaCloudLink(target: ProjectCloudTarget): ProjectCloudTarget {
  const {
    kind: _kind,
    projectId: _projectId,
    syncedNames: _syncedNames,
    syncedRevision: _syncedRevision,
    ...rest
  } = target
  return rest
}
