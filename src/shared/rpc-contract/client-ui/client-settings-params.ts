import { BotWorkIntroSchema } from '../../bots/settings/bot-work-intro'
import { BotCodeWorkSchema, BotQuestionsSchema } from '../../bots/settings/bot-work-choices'
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTaskProvider } from '../../work-items/task-providers'
import { TASK_VIEW_PRESET_IDS } from '../../work-items/task-preset-query'
import type { TaskProvider } from '../../work-items/task-providers'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { isStructuredAgentId } from '../../agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { normalizeDisabledTuiAgents } from '../../agent-launch/catalog/tui-agent-selection'
import {
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../agent-launch/choices/tui-agent-launch-defaults'
import { MACHINE_NAME_MAX_LENGTH } from '../../remote-runtime/host-metadata/machine-name'
import { normalizePRBotAuthorOverrides } from '../../source-control/review-comments/pr-bot-author-overrides'
import { normalizeNewTabMenuLayout } from '../../new-tab-menu/new-tab-menu-layout'
import { WorktreeVisibilityDefaultsUpdate } from '../workspaces/worktree-visibility-defaults-params'
import { WorkspaceCleanupRulesParam } from '../workspace-cleanup/workspace-cleanup-policy-params'
import { AGENT_CHAT_PERMISSION_MODES } from '../../agent-launch/permissions/agent-chat-permission-mode'
import { PR_AUTO_REFRESH_CADENCES } from '../../source-control/hosted-review/review-refresh-policy'
import { HOST_OWNED_SETTING_UPDATE_SHAPE } from '../../settings/host-owned-settings'
import { HostChatNamingUpdateSchema } from '../../settings/host-chat-naming-settings'
import {
  MAX_PROJECT_VIEW_ORDER_ID_LENGTH,
  MAX_PROJECT_VIEW_ORDER_KEY_LENGTH,
  MAX_PROJECT_VIEW_ORDER_PROJECTS,
  MAX_PROJECT_VIEW_ORDER_VIEWS,
  normalizeProjectViewOrderByProject
} from '../../github/projects/project-view-order'

export const TaskProviderParam = lazyZodSchema(() =>
  z.custom<TaskProvider>(isTaskProvider, {
    message: 'Unknown task provider'
  })
)

export const PRBotAuthorOverrideUpdate = lazyZodSchema(() =>
  z.object({ author: z.string(), isBot: z.boolean() }).strict()
)

export const NativeChatSessionOptionPickBase = {
  modelId: z.string().trim().min(1).max(512),
  adoptModelAsLaunchDefault: z.boolean().optional()
}

export const NativeChatSessionOptionPick = lazyZodSchema(() =>
  z.union([
    z
      .object({
        ...NativeChatSessionOptionPickBase,
        optionId: z.enum(['model', 'effort', 'serviceTier']),
        value: z.string().trim().min(1).max(512)
      })
      .strict(),
    z
      .object({
        ...NativeChatSessionOptionPickBase,
        optionId: z.enum(['fastMode', 'ultracode', 'thinking']),
        value: z.boolean()
      })
      .strict()
  ])
)

// Any agent Orca launches: picks are keyed by agent id, and every native chat agent remembers them.
const NativeChatSessionOptionAgent = lazyZodSchema(() =>
  z.string().refine((value) => isTuiAgent(value) || isStructuredAgentId(value), {
    message: 'Unknown agent'
  })
)

export const NativeChatSessionOptionsMutation = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('apply-picks'),
        agent: NativeChatSessionOptionAgent,
        picks: z.array(NativeChatSessionOptionPick).min(1).max(8),
        /** The chat the picks were made in; a bot's conversation keeps them on the bot. Older clients omit it. */
        sessionId: z.string().trim().min(1).max(512).optional()
      })
      .strict(),
    z
      .object({
        type: z.literal('clear-model-if-missing'),
        agent: NativeChatSessionOptionAgent,
        availableModelIds: z.array(z.string().trim().min(1).max(512)).min(1).max(256)
      })
      .strict()
  ])
)

export const GitHubProjectRef = lazyZodSchema(() =>
  z
    .object({
      owner: z.string(),
      ownerType: z.enum(['organization', 'user']),
      number: z.number().int(),
      host: z.string().optional()
    })
    .strict()
)

export const GitHubProjectSettings = lazyZodSchema(() =>
  z
    .object({
      pinned: z.array(GitHubProjectRef),
      recent: z.array(
        GitHubProjectRef.extend({
          lastOpenedAt: z.string()
        }).strict()
      ),
      lastViewByProject: z.record(z.string(), z.object({ viewId: z.string() }).strict()),
      viewOrderByProject: z
        .record(
          z.string().trim().min(1).max(MAX_PROJECT_VIEW_ORDER_KEY_LENGTH),
          z
            .array(z.string().trim().min(1).max(MAX_PROJECT_VIEW_ORDER_ID_LENGTH))
            .max(MAX_PROJECT_VIEW_ORDER_VIEWS)
        )
        .refine((value) => Object.keys(value).length <= MAX_PROJECT_VIEW_ORDER_PROJECTS, {
          message: `At most ${MAX_PROJECT_VIEW_ORDER_PROJECTS} project view orders may be stored`
        })
        .transform((value) => normalizeProjectViewOrderByProject(value))
        .optional(),
      activeProject: GitHubProjectRef.nullable()
    })
    .strict()
)

const HostNotificationSettingsUpdate = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean().optional(),
      agentTaskComplete: z.boolean().optional(),
      agentNeedsInput: z.boolean().optional(),
      terminalBell: z.boolean().optional()
    })
    .strict()
)

export const SettingsUpdateObject = lazyZodSchema(() =>
  z
    .object({
      ...HOST_OWNED_SETTING_UPDATE_SHAPE,
      machineName: z.string().trim().max(MACHINE_NAME_MAX_LENGTH).optional(),
      worktreeVisibilityDefaults: WorktreeVisibilityDefaultsUpdate.optional(),
      defaultTuiAgent: z
        .unknown()
        .transform((value) =>
          value === null || value === 'blank' || isTuiAgent(value) ? value : undefined
        )
        .optional(),
      disabledTuiAgents: z
        .unknown()
        .transform((value) => normalizeDisabledTuiAgents(value))
        .optional(),
      agentDefaultArgs: z
        .unknown()
        .transform((value) => normalizeTuiAgentArgsRecord(value))
        .optional(),
      agentDefaultEnv: z
        .unknown()
        .transform((value) => normalizeTuiAgentEnvRecord(value))
        .optional(),
      defaultTaskSource: TaskProviderParam.optional(),
      visibleTaskProviders: z.array(TaskProviderParam).optional(),
      defaultTaskViewPreset: z.enum(TASK_VIEW_PRESET_IDS).optional(),
      experimentalNewWorktreeCardStyle: z.boolean().optional(),
      experimentalWorktreeCardV2: z.boolean().optional(),
      worktreeCardDetailsRow: z.boolean().optional(),
      /** The host-side switch for bots, so a headless server can turn them on. */
      botsEnabled: z.boolean().optional(),
      agentStatusHooksEnabled: z.boolean().optional(),
      claudeSubagentNavigationEnabled: z.boolean().optional(),
      defaultRepoSelection: z.array(z.string()).nullable().optional(),
      defaultLinearTeamSelection: z.array(z.string()).nullable().optional(),
      compactWorktreeCards: z.boolean().optional(),
      minimaxGroupId: z.string().optional(),
      minimaxUsageModels: z.string().optional(),
      minimaxEndpoint: z.enum(['overseas', 'cn']).optional(),
      zcodePlanSite: z.enum(['zai', 'bigmodel']).optional(),
      githubProjects: GitHubProjectSettings.optional(),
      prBotAuthorOverrides: z
        .unknown()
        .transform((value) => normalizePRBotAuthorOverrides(value))
        .optional(),
      nativeChatPermissionMode: z.enum(AGENT_CHAT_PERMISSION_MODES).optional(),
      botFollowUps: z.enum(['queue', 'steer']).optional(),
      botCodeWork: BotCodeWorkSchema.optional(),
      botQuestions: BotQuestionsSchema.optional(),
      botWorkIntro: BotWorkIntroSchema.optional(),
      nativeChatQueueFollowUps: z.boolean().optional(),
      nativeChatCiResultLines: z.boolean().optional(),
      chatNaming: HostChatNamingUpdateSchema.optional(),
      /** This host's own notification switches; see HOST_NOTIFICATION_SETTINGS_RUNTIME_CAPABILITY. */
      hostNotifications: HostNotificationSettingsUpdate.optional(),
      workspaceCleanupPolicy: WorkspaceCleanupRulesParam.optional(),
      prAutoRefresh: z.enum(PR_AUTO_REFRESH_CADENCES).optional(),
      newTabMenuLayout: z.unknown().transform(normalizeNewTabMenuLayout).optional(),
      floatingTerminalNewTabMenuLayout: z.unknown().transform(normalizeNewTabMenuLayout).optional()
    })
    .strict()
)

export const SettingsUpdate = lazyZodSchema(() => SettingsUpdateObject.default({}))
