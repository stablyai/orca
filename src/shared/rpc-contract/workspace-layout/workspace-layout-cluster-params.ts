import * as z from 'zod'

const OnTab = { workspace: z.string().min(1), tabId: z.string().min(1) }

const TabClusterRecord = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(60),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  collapsed: z.boolean().optional()
})

export const SetTabClusterCommand = z.object({
  type: z.literal('setTabCluster'),
  ...OnTab,
  cluster: TabClusterRecord.nullable()
})

export const UpdateTabClusterCommand = z.object({
  type: z.literal('updateTabCluster'),
  ...OnTab,
  groupId: z.string().min(1),
  clusterId: z.string().min(1),
  name: z.string().trim().min(1).max(60).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
  collapsed: z.boolean().optional()
})

export const MoveTabClusterCommand = z.object({
  type: z.literal('moveTabCluster'),
  ...OnTab,
  groupId: z.string().min(1),
  clusterId: z.string().min(1),
  index: z.number().int().nonnegative()
})
