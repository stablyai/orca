import type { HostOwnedSettings } from './host-owned-settings'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../orchestration/workers/nested-worker-depth'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../terminal-themes/terminal-theme-defaults'

/** What the host acts on when its profile has no value. */
export const HOST_OWNED_SETTING_FALLBACKS: HostOwnedSettings = {
  branchPrefix: 'git-username',
  branchPrefixCustom: '',
  nestWorkspaces: true,
  refreshLocalBaseRefOnWorktreeCreate: false,
  localBaseRefSuggestionDismissed: false,
  codexShareHistoryAcrossAccounts: true,
  providerAccountOrder: {},
  automaticAccountSwitching: false,
  pausedAccounts: {},
  deleteChatHistoryWithWorkspace: false,
  deleteOrcaChatsWithWorkspace: false,
  deleteAgentTranscriptsWithWorkspace: false,
  nativeChatAutoName: true,
  nativeChatAutoContinueAfterUsageLimit: true,
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatIdleCompaction: true,
  nativeChatClaudeArtifactTool: false,
  antigravityAutoCompactOverride: null,
  nativeChatInheritShellEnvironment: true,
  nativeChatShellEnvironmentVariables: [],
  agentDefaultSurface: 'terminal',
  terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
  terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
  terminalUseSeparateLightTheme: true,
  antigravityGoogleSignIn: 'auto',
  antigravityServerAutoUpdateEnabled: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: NESTED_WORKER_MAX_DEPTH_DEFAULT,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false,
  giteaApiBaseUrl: null
}
