import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { toRuntimeExecutionHostId } from '../../execution-host/execution-host'
import {
  adoptEndpointProjectCatalog,
  adoptEndpointRepo
} from '../../project/catalog/endpoint-catalog-adoption'
import { ProjectGroupSchema } from './project-section-catalog-schema'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import { projectHostSetupProjectionFromRepos } from '../../project/host-setup/project-host-setup-projection'
import type { Project, ProjectHostSetup } from '../../project/project-types'
import type { Repo } from '../../repository/repo-types'
import type { RuntimeRpcResponse } from '../../remote-runtime/rpc/runtime-rpc-envelope'
import type { PairedServerCatalog } from './sidebar-project-catalog'
import { salvagingArray } from '../../validation/zod-salvage'

// The server's own rows as it sends them; the adoption and projection steps normalize the rest.
function rowWith<T>(...keys: string[]) {
  const identity = z.looseObject(Object.fromEntries(keys.map((key) => [key, z.string()])))
  return z.custom<T>((value) => identity.safeParse(value).success)
}

const RepoListReplySchema = lazyZodSchema(() =>
  z.object({
    repos: salvagingArray(rowWith<Repo>('id', 'path', 'displayName'))
  })
)
const ProjectGroupListReplySchema = lazyZodSchema(() =>
  z.object({ groups: salvagingArray(ProjectGroupSchema) })
)
const ProjectListReplySchema = lazyZodSchema(() =>
  z.object({ projects: salvagingArray(rowWith<Project>('id')) })
)
const ProjectHostSetupListReplySchema = lazyZodSchema(() =>
  z.object({
    setups: salvagingArray(rowWith<ProjectHostSetup>('id', 'projectId', 'repoId'))
  })
)

function answer<Schema extends z.ZodType>(
  response: PromiseSettledResult<RuntimeRpcResponse<unknown>>,
  schema: Schema
): z.output<Schema> | null {
  if (response.status !== 'fulfilled' || !response.value.ok) {
    return null
  }
  const parsed = schema.safeParse(response.value.result)
  return parsed.success ? parsed.data : null
}

/** Fetch the server’s repos/groups/projects/setups; failed repo reads return null and failed group reads retain previous groups. */
export async function fetchPairedServerCatalog(
  environmentId: string,
  call: (method: string) => Promise<RuntimeRpcResponse<unknown>>,
  previous: PairedServerCatalog | null
): Promise<PairedServerCatalog | null> {
  const [repoReply, groupReply, projectReply, setupReply] = await Promise.allSettled(
    ['repo.list', 'projectGroup.list', 'project.list', 'projectHostSetup.list'].map((method) =>
      call(method)
    )
  )
  const repoList = answer(repoReply, RepoListReplySchema)
  if (!repoList) {
    return null
  }
  const target = { kind: 'environment', environmentId } as const
  const hostId = toRuntimeExecutionHostId(environmentId)
  const repos = repoList.repos.map((repo) => adoptEndpointRepo(target, repo))
  const groups = answer(groupReply, ProjectGroupListReplySchema)?.groups.map(
    (group): ProjectGroup => ({ ...group, executionHostId: hostId })
  )
  const projects = answer(projectReply, ProjectListReplySchema)?.projects
  const setups = answer(setupReply, ProjectHostSetupListReplySchema)?.setups
  return {
    hostId,
    repos,
    projectGroups: groups ?? previous?.projectGroups ?? [],
    ...(!groups && { groupsUnconfirmed: true as const }),
    // Why the derived projection: an older server answers repo.list but not the project reads.
    projection:
      projects && setups
        ? adoptEndpointProjectCatalog(target, projects, setups)
        : projectHostSetupProjectionFromRepos(repos)
  }
}
