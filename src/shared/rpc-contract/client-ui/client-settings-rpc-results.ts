import type { AgentLaunchSettings } from '../../agent-launch/choices/agent-launch-settings'
import type { NativeChatDefaultSettings } from '../../agent-launch/choices/structured-native-chat-launch-route'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { GlobalWindowsRuntimeDefault } from '../../execution-host/project-runtime-preference'
import type { HostNotificationSettings } from '../../notifications/notification-settings-types'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { HostChatNamingSettings } from '../../settings/host-chat-naming-settings'
import type { ReportedHostOwnedSettings } from '../../settings/host-owned-settings'
import type { UnifiedSidebarView } from '../../settings/unified-sidebar-view'
import type { SourceControlAiActionDefaults } from '../../source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiPrCreationDefaults } from '../../source-control/ai/settings/source-control-ai-settings-types'
import type { VoiceSettings } from '../../speech/speech-types'
import type { TerminalQuickCommand } from '../../terminal/quick-commands/terminal-quick-command-types'
import type {
  WorkspaceCleanupRules,
  WorkspaceCleanupRulesInput
} from '../../workspace-cleanup/workspace-cleanup-policy'
import type { MayLack } from '../older-host-reply'

/** Settings the host works out from their own saved value alone. */
export type ClientReadableSettingKey =
  | 'agentStatusHooksEnabled'
  | 'claudeSubagentNavigationEnabled'
  | 'terminalCopyTrimsGutter'
  | 'terminalScrollOnUserInput'
  | 'terminalScrollbackRows'
  | 'terminalWordSeparator'
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'visibleTaskProviders'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'skillsPageAvailable'
  | 'worktreeCardStyleInSettings'
  | 'worktreeCardDetailsRow'
  | 'compactWorktreeCards'
  | 'showPinnedWorktreesInGroups'
  | 'minimaxGroupId'
  | 'minimaxUsageModels'
  | 'minimaxEndpoint'
  | 'zcodePlanSite'
  | 'prBotAuthorOverrides'
  | 'sourceControlGroupOrder'
  | 'sourceControlCompareAgainstUpstream'
  | 'prAutoRefresh'
  | 'diffShowWhitespace'
  | 'newTabMenuLayout'
  | 'floatingTerminalNewTabMenuLayout'
  | 'nativeChatTurnDiffSummary'
  | 'nativeChatLinkBareGitHubReferences'

/** The Source Control AI switch and saved per-action launch recipes (agent, prompt template, agent args), already migrated. */
export type RuntimeClientSourceControlAi = {
  /** Absent on older hosts, which read as on. */
  enabled: boolean
  actions: SourceControlAiActionDefaults
  /** Absent on older hosts, which read as all off. */
  prCreationDefaults?: SourceControlAiPrCreationDefaults
}

/** Safe paired projection: host labels only; filesystem defaults stay host-private. */
export type RuntimeHostDisplayLabelOverrides = Partial<
  Record<ExecutionHostId, { displayLabel: string }>
>

export type RuntimeClientSettings = Pick<
  GlobalSettings,
  | 'botsEnabled'
  | 'defaultTuiAgent'
  | 'defaultWorktreeHostId'
  | 'newWorkspaceSetupOnly'
  | 'disabledTuiAgents'
  | 'agentCmdOverrides'
  | 'agentDefaultArgs'
  | 'agentDefaultEnv'
  | 'worktreeVisibilityDefaults'
  | 'machineName'
  | 'nativeChatPermissionMode'
  | 'botFollowUps'
  | 'botCodeWork'
  | 'botQuestions'
  | 'nativeChatQueueFollowUps'
  | 'nativeChatCiResultLines'
> & {
  /** Present on hosts that accept paired edits to their artifact publishing setting. */
  artifactSharingBlockedByTeam?: boolean
  /** Always set; older hosts omit it, so clients must not write it to them (settings.update is strict). */
  workspaceCleanupPolicy: WorkspaceCleanupRules
  hostSettingOverrides: RuntimeHostDisplayLabelOverrides
  sourceControlAi: RuntimeClientSourceControlAi
  /** This host's Chat or CLI choice for new agents; null on a headless host nobody set one on. Absent on older hosts. */
  nativeChatDefaults: NativeChatDefaultSettings | null
  /** Windows host default for local projects without a saved runtime preference. Absent on older hosts. */
  localWindowsRuntimeDefault: GlobalWindowsRuntimeDefault
  /** Models directory and microphone stay host-private. */
  voice: Pick<VoiceSettings, 'enabled' | 'sttModel'>
  /** Not `notifications`: older paired browsers merge that key over their own switches. */
  hostNotifications: HostNotificationSettings
  /** This host's conversationName recipe, model override, and custom naming command. Projected only for paired desktop callers (#72122). */
  chatNaming?: HostChatNamingSettings
  /** Where a phone's Linear account setup goes (the "New projects open on" host); the phone reads it once
   *  when setup starts so a later change cannot move the key. Absent on older hosts. */
  trackerAccountHost: ExecutionHostId
  /** Set from when a history cleanup change applies here until it is saved, as a restart could revert it. */
  historyCleanupUnsaved?: true
  newChatsStartIn: UnifiedSidebarView['newChatsStartIn']
} & ReportedHostOwnedSettings &
  Pick<GlobalSettings, ClientReadableSettingKey>

/** An older host omits the settings it does not know. */
export type HostSettingsReply = Partial<
  Omit<RuntimeClientSettings, 'sourceControlAi' | 'workspaceCleanupPolicy'> & {
    sourceControlAi: MayLack<RuntimeClientSourceControlAi, 'enabled'>
    workspaceCleanupPolicy: WorkspaceCleanupRulesInput
  }
>

export type ClientSettingsRpcResults = {
  'settings.get': { settings: HostSettingsReply; botsBlockedByTeam?: boolean }
  'settings.getAgentLaunch': { settings: AgentLaunchSettings }
  'settings.getTerminalQuickCommands': { terminalQuickCommands: TerminalQuickCommand[] }
  'settings.mutateAgentLaunch': { settings: AgentLaunchSettings }
  'settings.update': { settings: HostSettingsReply; botsBlockedByTeam?: boolean }
  'settings.updatePRBotAuthorOverride': { settings: HostSettingsReply }
  'settings.updateTerminalQuickCommands': { terminalQuickCommands: TerminalQuickCommand[] }
}
