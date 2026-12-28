import * as z from 'zod'
import { normalizedExecutionHostIdSchema as hostIdSchema } from '../../execution-host/execution-host-id-schema'
import type { ProjectHostSetupMethod } from '../../project/project-types'
import type {
  ProjectGroup,
  ProjectGroupCreatedFrom
} from '../../project/groups/project-group-types'
import type { RepoKind } from '../../repository/repo-types'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import { hostUnionArms, salvagedOptional, salvagingArray } from '../../validation/zod-salvage'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const MobileProjectSectionsParams = lazyZodSchema(() =>
  z.object({ workspaceSearch: z.boolean().optional() }).optional()
)

// Read sidebar-feed/mobileRelay.projectSections catalogs; MobileProjectSectionCatalog is the sender shape.

const SETUP_METHOD_ARMS = hostUnionArms<ProjectHostSetupMethod>({
  'legacy-repo': true,
  'imported-existing-folder': true,
  cloned: true,
  provisioned: true
})
const REPO_KIND_ARMS = hostUnionArms<RepoKind>({ git: true, folder: true })
const PROJECT_ORDER_BY_ARMS = hostUnionArms<ProjectOrderBy>({ manual: true, recent: true })

const repoSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    displayName: z.string(),
    path: z.string(),
    badgeColor: salvagedOptional('badgeColor', z.string()),
    addedAt: salvagedOptional('addedAt', z.number()),
    connectionId: salvagedOptional('connectionId', z.string().nullable()),
    executionHostId: salvagedOptional('executionHostId', hostIdSchema),
    // Older desktops omit both; the project then lists ungrouped, as it did.
    projectGroupId: salvagedOptional('projectGroupId', z.string().nullable()),
    projectGroupOrder: salvagedOptional('projectGroupOrder', z.number()),
    // Older desktops omit it; the project then stays listed, as it did.
    hiddenAt: salvagedOptional('hiddenAt', z.number()),
    // Older desktops omit it; a folder project's row then lists no hidden project's rows, as it did.
    kind: salvagedOptional('kind', z.enum(REPO_KIND_ARMS)),
    // Decoded where drawn (readMobileRepoIcon), so an arm this build lacks still keeps the row.
    repoIcon: z.unknown().optional()
  })
)

const setupSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    projectId: z.string(),
    hostId: hostIdSchema,
    repoId: z.string(),
    path: z.string(),
    displayName: z.string(),
    // Why the fallback: only 'provisioned' changes grouping, so a newer arm groups as a checkout.
    setupMethod: z.enum(SETUP_METHOD_ARMS).catch('legacy-repo'),
    kind: salvagedOptional('kind', z.enum(REPO_KIND_ARMS)),
    connectionId: salvagedOptional('connectionId', z.string().nullable()),
    executionHostId: salvagedOptional('executionHostId', hostIdSchema)
  })
)

const PROJECT_GROUP_CREATED_FROM_ARMS = hostUnionArms<ProjectGroupCreatedFrom>({
  manual: true,
  'folder-scan': true,
  migration: true,
  'thread-home': true
})

export const ProjectGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentPath: z.string().nullable(),
  connectionId: salvagedOptional('connectionId', z.string().nullable()),
  executionHostId: salvagedOptional('executionHostId', z.string().nullable()),
  parentGroupId: z.string().nullable(),
  createdFrom: z.enum(PROJECT_GROUP_CREATED_FROM_ARMS).catch('manual'),
  tabOrder: z.number(),
  rootProjectOrder: salvagedOptional('rootProjectOrder', z.number().finite()),
  isCollapsed: z.boolean(),
  color: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number()
}) satisfies z.ZodType<ProjectGroup, unknown>

export const ProjectSectionCatalogSchema = lazyZodSchema(() =>
  z.object({
    repos: salvagingArray(repoSchema),
    projects: salvagingArray(z.object({ id: z.string(), displayName: z.string() })),
    setups: salvagingArray(setupSchema),
    // Until the phone has read the shared UI value (projectOrderBy, ui.get), it orders by this.
    projectOrderBy: z.enum(PROJECT_ORDER_BY_ARMS).catch('manual'),
    retainedWindowSnapshot: salvagedOptional('retainedWindowSnapshot', z.boolean()),
    unconfirmedHosts: salvagedOptional('unconfirmedHosts', z.array(hostIdSchema)),
    unconfirmedGroupHosts: salvagedOptional('unconfirmedGroupHosts', z.array(hostIdSchema)),
    unconfirmedMembershipHosts: salvagedOptional(
      'unconfirmedMembershipHosts',
      z.array(hostIdSchema)
    ),
    // Every host's project groups, which the phone's list nests under; older desktops omit it.
    projectGroups: salvagedOptional('projectGroups', salvagingArray(ProjectGroupSchema))
  })
)

/** The desktop sidebar's Project grouping inputs, as a reader holds them. */
export type ServedProjectSections = z.output<typeof ProjectSectionCatalogSchema>
