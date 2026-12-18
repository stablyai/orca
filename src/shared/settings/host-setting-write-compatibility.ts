import type { HostOwnedSettingKey } from './host-owned-settings'
// COMPAT(host-setting-writes): hosts older than `hostSettingWrites` accept exactly the keys they report from this set.
export const HOST_SETTINGS_WRITABLE_WHEN_REPORTED: ReadonlySet<string> =
  new Set<HostOwnedSettingKey>([
    'branchPrefix',
    'branchPrefixCustom',
    'nestWorkspaces',
    'refreshLocalBaseRefOnWorktreeCreate',
    'localBaseRefSuggestionDismissed',
    'codexShareHistoryAcrossAccounts',
    'codexTerminalServerIsolation',
    'deleteChatHistoryWithWorkspace',
    'deleteOrcaChatsWithWorkspace',
    'deleteAgentTranscriptsWithWorkspace',
    'nativeChatAutoContinueAfterUsageLimit',
    'nativeChatResumeWorkOnRestart',
    'nativeChatIdleStopMinutes',
    'nativeChatInheritShellEnvironment',
    'nativeChatShellEnvironmentVariables',
    'agentDefaultSurface',
    'terminalThemeDark',
    'terminalThemeLight',
    'terminalUseSeparateLightTheme',
    'antigravityGoogleSignIn',
    'antigravityServerAutoUpdateEnabled',
    'providerAccountOrder',
    'nativeChatAutoName'
  ])
