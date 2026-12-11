// A three-way merge per name between this desktop, what it last synced (the base) and Orca Cloud,
// so admins editing the same Cloud project from different desktops keep each other's changes.
// Plain values and secret stages only; secret values never come down and are never stored.
import type {
  CloudProjectSecretStage,
  CloudProjectUpdateInput,
  CloudProjectView
} from '../../hosted-sandbox/cloud-project-wire'
import type { Repo } from '../../repository/repo-types'
import type { Project, ProjectConfig } from '../project-types'
import {
  cloudProjectPatch,
  desiredCloudProject,
  type DesiredCloudProject,
  type OrcaCloudProjectOptions,
  type OrcaCloudProjectRefusal
} from './project-cloud-link'
import type { ProjectCloudTarget } from './project-cloud-target-types'

export type CloudSyncedState = NonNullable<ProjectCloudTarget['synced']>

/**
 * Per name: unchanged on one side takes the other side (a remote delete included); changed on
 * both, the desktop wins; absent from the base, the desktop keeps what it has and adopts the rest.
 */
export function mergeByName<V extends string>(
  local: Readonly<Record<string, V>>,
  base: Readonly<Record<string, V>> | undefined,
  remote: Readonly<Record<string, V>>
): Record<string, V> {
  const merged: Record<string, V> = {}
  const names = new Set([...Object.keys(local), ...Object.keys(base ?? {}), ...Object.keys(remote)])
  for (const name of names) {
    const inLocal = Object.hasOwn(local, name)
    const inRemote = Object.hasOwn(remote, name)
    let pick: V | undefined
    if (!base || !Object.hasOwn(base, name)) {
      pick = inLocal ? local[name] : remote[name]
    } else {
      const localChanged = !inLocal || local[name] !== base[name]
      const remoteChanged = !inRemote || remote[name] !== base[name]
      pick = localChanged || !remoteChanged ? local[name] : remote[name]
    }
    if (pick !== undefined) {
      merged[name] = pick
    }
  }
  return merged
}

function stagesOf(
  secrets: readonly { name: string; stage: CloudProjectSecretStage }[]
): Record<string, CloudProjectSecretStage> {
  return Object.fromEntries(secrets.map((secret) => [secret.name, secret.stage]))
}

/** What a successful sync leaves in Orca Cloud: the base for the next merge. */
export function syncedStateOf(desired: DesiredCloudProject): CloudSyncedState {
  return { envVars: { ...desired.envVars }, secrets: stagesOf(desired.secrets) }
}

/** The desktop config holding the merged names; variables Cloud refuses stay as they are. */
function mergedConfig(
  config: ProjectConfig | undefined,
  local: DesiredCloudProject,
  envVars: Record<string, string>,
  secrets: Record<string, CloudProjectSecretStage>
): ProjectConfig | null {
  const nextEnv = { ...config?.envVars }
  for (const name of Object.keys(local.envVars)) {
    delete nextEnv[name]
  }
  Object.assign(nextEnv, envVars)
  const localSecretNames = new Set(local.secrets.map((secret) => secret.name))
  const nextDeclarations = (config?.secretDeclarations ?? []).flatMap((declaration) => {
    const name = declaration.name.trim()
    if (!localSecretNames.has(name)) {
      return [declaration]
    }
    const stage = secrets[name]
    if (!stage) {
      return []
    }
    return [(declaration.stage ?? 'runtime') === stage ? declaration : { ...declaration, stage }]
  })
  for (const [name, stage] of Object.entries(secrets)) {
    if (!localSecretNames.has(name)) {
      nextDeclarations.push({ name, stage })
    }
  }
  const next = { ...config, envVars: nextEnv, secretDeclarations: nextDeclarations }
  const same =
    JSON.stringify(next.envVars) === JSON.stringify(config?.envVars ?? {}) &&
    JSON.stringify(next.secretDeclarations) === JSON.stringify(config?.secretDeclarations ?? [])
  return same ? null : next
}

export function planCloudProjectSync(
  project: Pick<Project, 'members' | 'sourceRepoIds' | 'config' | 'cloudTarget'>,
  repos: readonly Pick<Repo, 'id' | 'gitRemoteIdentity'>[],
  remote: Pick<CloudProjectView, 'repos' | 'envVars' | 'secrets' | 'revision'>,
  options: OrcaCloudProjectOptions = {}
):
  | {
      ok: true
      /** The desktop config after taking remote changes; null when it already holds them. */
      adopted: ProjectConfig | null
      desired: DesiredCloudProject
      patch: CloudProjectUpdateInput | null
    }
  | { ok: false; refusal: OrcaCloudProjectRefusal } {
  const local = desiredCloudProject(project, repos, options)
  if (!local.ok) {
    return local
  }
  const base = project.cloudTarget?.synced
  const adopted = mergedConfig(
    project.config,
    local.desired,
    mergeByName(local.desired.envVars, base?.envVars, remote.envVars),
    mergeByName(stagesOf(local.desired.secrets), base?.secrets, stagesOf(remote.secrets))
  )
  const resolved = adopted
    ? desiredCloudProject({ ...project, config: adopted }, repos, options)
    : local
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
