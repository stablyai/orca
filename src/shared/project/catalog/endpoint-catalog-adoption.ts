// The host stamp rows take entering a client's all-host catalog; shared so the phone matches the desktop.
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../execution-host/execution-host'
import {
  normalizeProjectHostSetupRow,
  normalizeProjectHostSetupRows,
  normalizeProjectRows
} from './project-catalog-row-normalization'
import type { ProjectHostSetupProjection } from '../host-setup/project-host-setup-projection'
import type { ProjectMember } from '../project-config-types'
import type { Project, ProjectHostSetup } from '../project-types'
import type { Repo } from '../../repository/repo-types'
import type { RuntimeClientTarget } from '../../remote-runtime/host-catalog/runtime-client-target'

export function adoptEndpointRepo(target: RuntimeClientTarget, repo: Repo): Repo {
  if (target.kind === 'environment') {
    // `connectionId` survives: on a server's row it names that server's nested SSH target.
    return { ...repo, executionHostId: toRuntimeExecutionHostId(target.environmentId) }
  }
  if (repo.connectionId) {
    return { ...repo, executionHostId: getRepoExecutionHostId(repo) }
  }
  return repo.executionHostId ? repo : { ...repo, executionHostId: LOCAL_EXECUTION_HOST_ID }
}

export function adoptEndpointProjectHostSetup(
  target: RuntimeClientTarget,
  setup: ProjectHostSetup
): ProjectHostSetup {
  // Normalize every setup crossing IPC/RPC here; remote declared types are not validation.
  const adopted = normalizeProjectHostSetupRow(setup)
  if (target.kind !== 'environment') {
    return adopted
  }
  const hostId = toRuntimeExecutionHostId(target.environmentId)
  const executionHostId = adopted.executionHostId ?? adopted.hostId
  return {
    ...adopted,
    hostId,
    executionHostId: executionHostId === LOCAL_EXECUTION_HOST_ID ? hostId : executionHostId,
    runtimeOwnerEnvironmentId: target.environmentId,
    // Why: paired clients route through the HUB and must not treat its private SSH target as client-local configuration.
    connectionId: null
  }
}

export function adoptEndpointProject(target: RuntimeClientTarget, project: Project): Project {
  if (target.kind === 'local') {
    return project
  }
  const hostId = toRuntimeExecutionHostId(target.environmentId)
  // Nested imports can save the endpoint's path alongside a repo ID without a host.
  const isEndpointLocal = (member: ProjectMember) =>
    member.sourceHostId === LOCAL_EXECUTION_HOST_ID ||
    (!member.sourceHostId && Boolean(member.repoId && member.sourcePath))
  if (!project.members?.some(isEndpointLocal)) {
    return project
  }
  return {
    ...project,
    members: project.members.map((member) =>
      isEndpointLocal(member) ? { ...member, sourceHostId: hostId } : member
    )
  }
}

/** Translates client-projected endpoint host bindings for outbound writes:
 *  - Members owned by the destination endpoint become endpoint-local (`local`).
 *  - Members owned by the desktop (`local`) have their desktop-local path stripped so the remote server cannot claim it. */
export function translateProjectMembersForEndpoint(
  target: RuntimeClientTarget,
  members: Project['members']
): Project['members'] {
  if (target.kind === 'local' || !members) {
    return members
  }
  const hostId = toRuntimeExecutionHostId(target.environmentId)
  return members.map((member) => {
    if (member.sourceHostId === hostId) {
      return { ...member, sourceHostId: LOCAL_EXECUTION_HOST_ID }
    }
    if (member.sourceHostId === LOCAL_EXECUTION_HOST_ID) {
      const { sourcePath: _omittedPath, sourceHostId: _omittedHost, ...rest } = member
      return rest
    }
    return member
  })
}

/** Preserves desktop-local disk member bindings when merging a remote endpoint's project response. */
export function preserveLocalDiskMembersAfterEndpointUpdate(
  existingMembers: Project['members'],
  adoptedProject: Project
): Project {
  if (!existingMembers || !adoptedProject.members) {
    return adoptedProject
  }
  const localById = new Map(
    existingMembers
      .filter((member) => member.sourceHostId === LOCAL_EXECUTION_HOST_ID && member.sourcePath)
      .map((member) => [member.id, member] as const)
  )
  if (localById.size === 0) {
    return adoptedProject
  }
  return {
    ...adoptedProject,
    members: adoptedProject.members.map((member) => {
      if (member.sourceHostId || member.sourcePath) {
        return member
      }
      const localBinding = localById.get(member.id)
      return localBinding
        ? { ...member, sourcePath: localBinding.sourcePath, sourceHostId: LOCAL_EXECUTION_HOST_ID }
        : member
    })
  }
}

/** An endpoint's `project.list` and `projectHostSetup.list` answers as a client's projection. */
export function adoptEndpointProjectCatalog(
  target: RuntimeClientTarget,
  projects: readonly Project[],
  setups: readonly ProjectHostSetup[]
): ProjectHostSetupProjection {
  if (target.kind === 'local') {
    return {
      projects: normalizeProjectRows([...projects]),
      setups: normalizeProjectHostSetupRows([...setups])
    }
  }
  return {
    // Normalize projects too: independently updated hosts can send rows violating declared types.
    projects: normalizeProjectRows([...projects]).map((project) =>
      adoptEndpointProject(target, project)
    ),
    setups: setups.map((setup) => adoptEndpointProjectHostSetup(target, setup))
  }
}
