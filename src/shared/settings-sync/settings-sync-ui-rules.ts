import { z } from 'zod'
import { WORKTREE_CARD_PROPERTIES } from '../worktree/row-display/card-properties'
import type { SettingRule } from './settings-sync-schemas'

export const WORKTREE_CARD_PROP_IDS = new Set<string>(WORKTREE_CARD_PROPERTIES)

export const STATUS_BAR_ITEM_IDS = new Set<string>([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'ssh',
  'resource-usage',
  'ports',
  'git-blame'
])

export const STATUS_BAR_USAGE_PROVIDER_IDS = new Set<string>([
  'claude',
  'codex',
  'gemini',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'antigravity',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek'
])

export const PORTABLE_UI_SETTING_KEYS = [
  'statusBarVisible',
  'statusBarItems',
  'usagePercentageDisplay',
  'statusBarUsageMode',
  'statusBarUsageFormat',
  'worktreeCardProperties',
  'workspaceStatuses',
  'showAgentModels',
  'agentActivityDisplayMode',
  'activityBarPosition',
  'activityBarOrder',
  'activityBarHidden',
  'groupBy',
  'sortBy',
  'projectOrderBy',
  'sidebarProjectsFirst',
  'hideSleepingWorkspaces',
  'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces',
  'hideCliCreatedWorkspaces',
  'hideDetachedHeadWorkspaces',
  'hideWorkspacesFromOtherDevices',
  'hideBotCreatedWorkspaces',
  'alwaysShowDefaultBranchWorkspace',
  'petVisible',
  'petSize',
  'browserDefaultSearchEngine'
] as const

export function buildPortableUiSettingRules(args: {
  finiteNumber: (min: number, max: number) => z.ZodTypeAny
  boundedString: (max: number) => z.ZodTypeAny
  statusBarUsageFormatSchema: z.ZodTypeAny
}): Record<string, SettingRule> {
  const { finiteNumber, boundedString, statusBarUsageFormatSchema } = args
  const workspaceStatusDefSchema = z.object({
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(64),
    color: boundedString(40).optional(),
    icon: boundedString(40).optional()
  })

  return {
    statusBarVisible: { category: 'appearance', schema: z.boolean() },
    statusBarItems: {
      category: 'appearance',
      schema: z.array(z.string().refine((v) => STATUS_BAR_ITEM_IDS.has(v))).max(32)
    },
    usagePercentageDisplay: { category: 'appearance', schema: z.enum(['used', 'remaining']) },
    statusBarUsageMode: { category: 'appearance', schema: z.enum(['verbose', 'compact']) },
    statusBarUsageFormat: { category: 'appearance', schema: statusBarUsageFormatSchema },
    worktreeCardProperties: {
      category: 'appearance',
      schema: z.array(z.string().refine((v) => WORKTREE_CARD_PROP_IDS.has(v))).max(32)
    },
    workspaceStatuses: {
      category: 'appearance',
      schema: z.array(workspaceStatusDefSchema).max(32)
    },
    showAgentModels: { category: 'appearance', schema: z.boolean() },
    agentActivityDisplayMode: { category: 'appearance', schema: z.enum(['compact', 'full']) },
    activityBarPosition: { category: 'appearance', schema: z.enum(['top', 'side']) },
    activityBarOrder: {
      category: 'appearance',
      schema: z.array(z.string().min(1).max(64)).max(32)
    },
    activityBarHidden: {
      category: 'appearance',
      schema: z.array(z.string().min(1).max(64)).max(32)
    },
    groupBy: {
      category: 'appearance',
      schema: z.enum(['none', 'workspace-status', 'repo', 'pr-status'])
    },
    sortBy: {
      category: 'appearance',
      schema: z.enum(['name', 'smart', 'recent', 'repo', 'manual'])
    },
    projectOrderBy: { category: 'appearance', schema: z.enum(['manual', 'recent']) },
    sidebarProjectsFirst: { category: 'appearance', schema: z.boolean() },
    hideSleepingWorkspaces: { category: 'appearance', schema: z.boolean() },
    hideDefaultBranchWorkspace: { category: 'appearance', schema: z.boolean() },
    hideAutomationGeneratedWorkspaces: { category: 'appearance', schema: z.boolean() },
    hideCliCreatedWorkspaces: { category: 'appearance', schema: z.boolean() },
    hideDetachedHeadWorkspaces: { category: 'appearance', schema: z.boolean() },
    hideWorkspacesFromOtherDevices: { category: 'appearance', schema: z.boolean() },
    hideBotCreatedWorkspaces: { category: 'appearance', schema: z.boolean() },
    alwaysShowDefaultBranchWorkspace: { category: 'appearance', schema: z.boolean() },
    petVisible: { category: 'appearance', schema: z.boolean() },
    petSize: { category: 'appearance', schema: finiteNumber(60, 360) },
    browserDefaultSearchEngine: {
      category: 'workflows',
      schema: z.enum(['google', 'duckduckgo', 'bing', 'kagi']).nullable()
    }
  }
}
