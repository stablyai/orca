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
  /** Last closed window's catalog, retained until the paired servers answer. */
  retainedWindowSnapshot?: boolean
  /** Paired servers whose cached project rows are available only for browsing. */
  unconfirmedHosts?: string[]
  /** A live window may still display the previous names while a server's group list is unavailable. */
  unconfirmedGroupHosts?: string[]
  /** Pairings whose retained repo registrations may still point to an old group. */
  unconfirmedMembershipHosts?: string[]
}

/** Null until a desktop window has published its sidebar catalog. */
export type MobileProjectSectionsResult = { catalog: MobileProjectSectionCatalog | null }

function sectionRepo(repo: Repo): MobileProjectSectionRepo {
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
    // Exclude uploaded data URLs: each repo icon can add hundreds of KB to every read.
    ...(repo.repoIcon && !(repo.repoIcon.type === 'image' && repo.repoIcon.src.startsWith('data:'))
      ? { repoIcon: repo.repoIcon }
      : {})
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
    // Why: like repos, groups reach phones without their hook commands.
    ...(projectGroups
      ? { projectGroups: projectGroups.map(({ hookSettings: _hooks, ...group }) => group) }
      : {})
  }
}
