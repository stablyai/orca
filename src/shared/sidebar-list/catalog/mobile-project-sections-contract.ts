import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { ProjectHostSetupProjection } from '../../project/host-setup/project-host-setup-projection'
import type {
  ProjectSectionProject,
  ProjectSectionSetup
} from '../sections/project-section-grouping'
import type { RepoIcon } from '../../repository/appearance/repo-icon'
import type { Repo } from '../../repository/repo-types'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'

// Desktop owns the sidebar grouping inputs the phone must match.
export const MOBILE_PROJECT_SECTIONS_METHOD = 'mobileRelay.projectSections'

/** A sidebar repo as Project sections read it; never its hooks, credentials or AI settings. */
export type MobileProjectSectionRepo = Pick<Repo, 'id' | 'displayName' | 'path' | 'badgeColor'> &
  Partial<
    Pick<
      Repo,
      | 'addedAt'
      | 'connectionId'
      | 'executionHostId'
      | 'projectGroupId'
      | 'projectGroupOrder'
      | 'hiddenAt'
      | 'kind'
    >
  > & { repoIcon?: RepoIcon }

export type MobileProjectSectionCatalog = {
  /** Every repo the sidebar holds, across hosts, in its header order. */
  repos: MobileProjectSectionRepo[]
  projects: ProjectSectionProject[]
  setups: ProjectSectionSetup[]
  projectOrderBy: ProjectOrderBy
  /** Every host's project groups, which the phone nests projects and folder workspaces under; older desktops omit it. */
  projectGroups?: ProjectGroup[]
}

/** Null until a desktop window has published its sidebar catalog. */
export type MobileProjectSectionsResult = { catalog: MobileProjectSectionCatalog | null }

// Exclude uploaded data URLs: each icon can add hundreds of KB to every read.
function catalogIcon(icon: RepoIcon | null | undefined): RepoIcon | undefined {
  return icon && !(icon.type === 'image' && icon.src.startsWith('data:')) ? icon : undefined
}

export function withoutInlineIcon({ icon, ...group }: ProjectGroup): ProjectGroup {
  const servedIcon = catalogIcon(icon)
  return { ...group, ...(servedIcon ? { icon: servedIcon } : {}) }
}

// Why: like repos, groups reach phones without their hook commands.
function sectionGroup({ hookSettings: _hooks, ...group }: ProjectGroup): ProjectGroup {
  return withoutInlineIcon(group)
}

function sectionRepo(repo: Repo): MobileProjectSectionRepo {
  const repoIcon = catalogIcon(repo.repoIcon)
  return {
    id: repo.id,
    displayName: repo.displayName,
    path: repo.path,
    badgeColor: repo.badgeColor,
    addedAt: repo.addedAt,
    ...(repo.connectionId !== undefined ? { connectionId: repo.connectionId } : {}),
    ...(repo.executionHostId ? { executionHostId: repo.executionHostId } : {}),
    // Why: the phone's list files a project under its group, in the group's order.
    ...(repo.projectGroupId ? { projectGroupId: repo.projectGroupId } : {}),
    ...(typeof repo.projectGroupOrder === 'number'
      ? { projectGroupOrder: repo.projectGroupOrder }
      : {}),
    // Why: a reader must drop a hidden project's header and rows, as the sidebar does.
    ...(typeof repo.hiddenAt === 'number' ? { hiddenAt: repo.hiddenAt } : {}),
    // Why: a shown folder project's row lists a hidden project's rows below it, as the sidebar does.
    ...(repo.kind ? { kind: repo.kind } : {}),
    ...(repoIcon ? { repoIcon } : {})
  }
}

/** The sidebar's repos, in its order, and the projection its project-header selector produced. */
export function buildMobileProjectSectionCatalog(
  repos: readonly Repo[],
  projection: ProjectHostSetupProjection,
  projectOrderBy: ProjectOrderBy,
  projectGroups?: readonly ProjectGroup[]
): MobileProjectSectionCatalog {
  return {
    repos: repos.map(sectionRepo),
    projects: projection.projects.map(({ id, displayName }) => ({ id, displayName })),
    setups: projection.setups.map((setup) => ({
      id: setup.id,
      projectId: setup.projectId,
      hostId: setup.hostId,
      repoId: setup.repoId,
      path: setup.path,
      displayName: setup.displayName,
      setupMethod: setup.setupMethod,
      ...(setup.kind ? { kind: setup.kind } : {}),
      ...(setup.connectionId !== undefined ? { connectionId: setup.connectionId } : {}),
      ...(setup.executionHostId ? { executionHostId: setup.executionHostId } : {})
    })),
    projectOrderBy,
    ...(projectGroups ? { projectGroups: projectGroups.map(sectionGroup) } : {})
  }
}
