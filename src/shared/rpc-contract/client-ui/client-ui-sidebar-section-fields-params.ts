import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKSPACE_GROUP_BY_VALUES } from '../../workspace-view/workspace-group-by'

export const ClientUiSidebarSectionFields = {
  groupBy: lazyZodSchema(() => z.enum(WORKSPACE_GROUP_BY_VALUES).optional()),
  tagOrderBy: lazyZodSchema(() => z.enum(['name', 'manual', 'activity']).optional()),
  manualRepoOrder: lazyZodSchema(() =>
    z.array(z.object({ hostId: z.string(), repoId: z.string() }).strict()).optional()
  ),
  manualTagOrder: lazyZodSchema(() => z.array(z.string()).optional())
}
