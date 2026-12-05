import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ClientUiWorkspaceFilterFields = {
  hideDefaultBranchWorkspace: lazyZodSchema(() => z.boolean().optional()),
  hideAutomationGeneratedWorkspaces: lazyZodSchema(() => z.boolean().optional()),
  hideCliCreatedWorkspaces: lazyZodSchema(() => z.boolean().optional()),
  hideDetachedHeadWorkspaces: lazyZodSchema(() => z.boolean().optional()),
  hideWorkspacesFromOtherDevices: lazyZodSchema(() => z.boolean().optional()),
  alwaysShowDefaultBranchWorkspace: lazyZodSchema(() => z.boolean().optional()),
  filterRepoIds: lazyZodSchema(() => z.array(z.string()).optional()),
  // Sidebar task groups; normalizeAgentTaskGroupsByWorkspace validates the shape on write.
  agentTaskGroupsByWorkspace: lazyZodSchema(() => z.record(z.string(), z.unknown()).optional()),
  // Offices; normalizeOffices validates the shape on write.
  offices: lazyZodSchema(() => z.array(z.unknown()).optional()),
  sidebarOfficeHeight: lazyZodSchema(() => z.number().finite().nullable().optional()),
  sidebarOfficeIndex: lazyZodSchema(() => z.number().int().min(0).max(2).nullable().optional())
}
