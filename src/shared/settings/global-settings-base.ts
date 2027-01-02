import type { UnifiedSidebarIntro } from './unified-sidebar-intro'
import type { UnifiedSidebarView } from './unified-sidebar-view'
import type { SettingsFileState } from './settings-file/settings-file-types'
import type { SidebarSectionsIntro } from './sidebar-sections-intro'
import type { ComputerAwakeMode } from '../app-lifecycle/computer-awake-mode'
import type { ProviderAccountOrder } from '../agent-accounts/provider-account-order'
import type { PausedAccounts } from './paused-accounts'
import type { WorkspaceChatHistorySettings } from './workspace-chat-history-settings'
import type { ProjectGroupingClientSettings } from '../project/grouping/project-grouping-settings'
import type { AntigravityChatAuthSettings } from '../agent-accounts/antigravity/antigravity-chat-auth-config'
import type { EmulatorOpeningSettings } from '../emulator/emulator-opening-preferences'
import type { EmulatorBootSettings } from '../emulator/emulator-boot-settings'
import type { EmulatorClipboardSettings } from '../emulator/emulator-clipboard-settings'
import type { BrowserExtensionGlobalSettings } from '../browser/extensions/browser-extension-settings'
import type { ClaudeAgentViewSettings } from '../agent-hook-listener/providers/claude/view/claude-agent-view'
import type { WorktreeCardDisplaySettings } from '../worktree/card-display-settings-types'
import type { PinnedWebsiteSettings } from '../browser/pinned-websites'
import type { BrowserLinkOpeningSettings } from '../browser/navigation/browser-link-opening-settings'
import type { DeclaredSettings } from './declared-settings'
import type { BrowserPasswordsGlobalSettings } from '../browser/passwords/browser-passwords-types'
import type { BrowserSignInImportGlobalSettings } from '../browser/cookies/browser-sign-in-import-offer'
import type { BrowserMemorySaverGlobalSettings } from '../browser/guest-lifecycle/browser-memory-saver'
import type { BrowserUseGlobalSettings } from '../browser/browser-use-settings'
import type { PerfNoticeGlobalSettings } from '../perf-notices/perf-notice-settings'
import type { ClaudeAccountSwitchSettings } from '../agent-accounts/claude/claude-account-switch-settings'
import type { AntigravityAccountSwitchSettings } from '../agent-accounts/antigravity/antigravity-account-switch-settings'
import type { NativeChatGlobalSettings } from '../native-chat/settings/native-chat-appearance-settings'
import type { PaneHeaderSettings } from '../workspace-layout/pane-header-buttons'
import type { NativeChatIdleStopSettings } from '../native-chat/settings/native-chat-idle-stop'
import type { SharedCodexServersSettings } from '../native-chat/settings/native-chat-shared-codex-servers'
import type { NativeChatUsageLimitAutoContinueSettings } from '../native-chat/settings/native-chat-usage-limit-auto-continue'
import type { EditorTypographySettings } from '../editor/appearance/editor-typography-settings-types'
import type { PluginAppearanceSettings } from '../plugins/appearance/plugin-appearance-settings-types'
import type { PluginFileTypeSuggestionSettings } from '../plugins/contributions/plugin-file-type'
import type { PluginUpdatePolicySettings } from '../plugins/catalog/plugin-update-policy'
import type { PluginSystemSettings } from '../plugins/plugin-system-settings'
import type { TerminalBoldBrightSettings } from '../terminal/appearance/terminal-bold-bright-settings'
import type { TerminalScrollSettings } from '../terminal/appearance/terminal-scroll-settings'
import type { TerminalDividerSettings } from '../terminal/appearance/terminal-divider-settings'
import type { TerminalPredictiveEchoGlobalSettings } from '../terminal/predictive-echo/settings'
import type { WorktreeDeletionPreferences } from '../worktree/removal/worktree-deletion-preferences'
import type { AgentPermissionGlobalSettings } from '../agent-launch/permissions/tui-agent-permission-choice'
import type { TerminalColorOverrideGlobalSettings } from '../terminal-themes/terminal-color-overrides'
import type { BotsGlobalSettings } from '../bots-global-settings'
import type { WindowMaterialSettings } from '../app-lifecycle/windows/window-material'
import type { EditorSaveSettings } from '../editor/saving/editor-save-settings'
import type { NestedWorkerDepthSettings } from '../orchestration/workers/nested-worker-depth'
import type { SshRemoteControlSettings } from '../remote-runtime/ssh/ssh-remote-control-settings'
import type { AgentWorkspaceTrustSettings } from '../agent-launch/permissions/agent-workspace-trust-decision'
import type { KeybindingGlobalSettings } from '../keybindings/global-settings'
import type { AgentHookConsentGlobalSettings } from '../agent-hook-listener/configuration/agent-hook-consent'
import type { FloatingWorkspaceRolloutSettings } from './floating-workspace-settings-types'
import type { WorkspaceBoardRolloutSettings } from './workspace-board-availability'
import type { WorkspaceCleanupPolicySettings } from '../workspace-cleanup/workspace-cleanup-policy'
import type { PRAutoRefreshSettings } from '../source-control/hosted-review/review-refresh-policy'
import type { GiteaGlobalSettings } from '../source-control/gitea-settings'
import type { ManagedAccountNameSettings } from '../agent-accounts/managed-account-display-names'
import type { NewTabMenuSettings } from '../new-tab-menu/new-tab-menu-layout'
import type { UiLanguageSettings } from '../i18n/ui-language-settings'
import type { ChatDeleteSettings } from '../agent-session/chat-deletion/orca-chat-delete'
import type { MobilePairingRelaySettings } from '../remote-runtime/pairing/mobile-pairing-relay-settings'
import type { UpdateGlobalSettings } from '../updater/automatic-update-mode'
import type { AutomaticAccountSwitchSettings } from './host-owned-settings'
import type { GeminiUsageSettings } from '../agent-usage/gemini-usage-settings'
import type { UncHostGlobalSettings } from '../file-access/unc-host'
import type {
  WslBridgeRemovalNoticeSetting,
  WslDriveLegacyGitSetting,
  WslRuntimeRetiredNoticeSetting
} from '../remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { WslMoveKeptEditsSetting } from '../wsl-move/wsl-move-kept-edit'
import type { WslDriveRuntimeAskSetting } from '../wsl-move/wsl-drive-runtime-ask'
import type { DefaultWorktreeHostSettings } from '../execution-host/default-worktree-host'
import type { PairingInterfaceSettings } from '../remote-runtime/pairing/pairing-interface-settings'
import type { CustomAcpAgentsSettings } from '../acp/custom-acp-agents'
import type { CustomCliAgentsSettings } from '../agent-launch/custom-cli-agents'

type DesktopWindowSettings = {
  /** Windows/Linux: close (X) hides to tray instead of quitting; Linux falls back to minimizing if no tray host is confirmed. */
  minimizeToTrayOnClose?: boolean
  /** macOS: toggles the additive menu-bar entry (Orca survives last-window close); doesn't change Dock behavior. */
  showMenuBarIcon?: boolean
  /** Linux: disables titlebar dragging and keeps only the close button. */
  linuxTilingWindowMode?: boolean
}

/** Settings groups owned by their feature modules and composed into GlobalSettings. */
export type GlobalSettingsBase = AntigravityChatAuthSettings &
  PinnedWebsiteSettings &
  PairingInterfaceSettings &
  DefaultWorktreeHostSettings &
  UncHostGlobalSettings &
  TerminalDividerSettings &
  TerminalPredictiveEchoGlobalSettings &
  GeminiUsageSettings &
  UpdateGlobalSettings &
  WorkspaceChatHistorySettings &
  ProjectGroupingClientSettings &
  EmulatorOpeningSettings &
  EmulatorClipboardSettings &
  EmulatorBootSettings &
  SshRemoteControlSettings &
  ClaudeAgentViewSettings &
  NativeChatGlobalSettings &
  PaneHeaderSettings &
  NativeChatIdleStopSettings &
  SharedCodexServersSettings &
  NativeChatUsageLimitAutoContinueSettings &
  WorktreeDeletionPreferences &
  WorktreeCardDisplaySettings &
  ClaudeAccountSwitchSettings &
  AntigravityAccountSwitchSettings &
  AutomaticAccountSwitchSettings &
  AgentPermissionGlobalSettings &
  BrowserLinkOpeningSettings &
  DeclaredSettings &
  BrowserExtensionGlobalSettings &
  PluginAppearanceSettings &
  EditorTypographySettings & {
    /** Defaults on for older profiles. Markdown always skips ambiguous character highlighting. */
    editorHighlightAmbiguousCharacters?: boolean
  } & PluginFileTypeSuggestionSettings &
  PluginUpdatePolicySettings &
  PluginSystemSettings &
  TerminalScrollSettings &
  TerminalBoldBrightSettings &
  TerminalColorOverrideGlobalSettings &
  WindowMaterialSettings &
  DesktopWindowSettings &
  EditorSaveSettings &
  BotsGlobalSettings &
  BrowserPasswordsGlobalSettings &
  BrowserSignInImportGlobalSettings &
  BrowserMemorySaverGlobalSettings &
  BrowserUseGlobalSettings &
  PerfNoticeGlobalSettings &
  NestedWorkerDepthSettings &
  AgentWorkspaceTrustSettings &
  KeybindingGlobalSettings &
  AgentHookConsentGlobalSettings &
  WorkspaceCleanupPolicySettings &
  PRAutoRefreshSettings &
  GiteaGlobalSettings &
  ManagedAccountNameSettings &
  NewTabMenuSettings &
  UiLanguageSettings &
  ChatDeleteSettings &
  MobilePairingRelaySettings &
  CustomAcpAgentsSettings &
  CustomCliAgentsSettings &
  FloatingWorkspaceRolloutSettings &
  WorkspaceBoardRolloutSettings &
  WslDriveLegacyGitSetting & {
    /** Frozen on first load. Only existing profiles retain the Skills page and sharing UI. */
    skillsPageAvailable?: boolean
    /** Hash of the parked OpenCode Go key, as stored, that lost to the machine-wide one, so clearing that one sticks. */
    legacyOpencodeGoApiKeySupersededHash?: string
    /** Experimental: run Desktop helper processes via the compiled Bun AOT runtime. */
    experimentalBunAotRuntime?: boolean
    /** Recorded when a user explicitly disables Bun AOT so staged rollouts never re-enable it. */
    experimentalBunAotRuntimeOptOut?: boolean
    /** Channel-scoped flag set once a remote rollout policy enrolls this install so disabled profiles skip boot disk I/O. */
    bunAotRolloutEnrolledChannels?: Partial<Record<'next' | 'stable', boolean>>
    /** Experimental: combine pack files in shallow clones too. Host-owned; default off. */
    experimentalShallowCloneRepack?: boolean
    /** Experimental: threads and workspaces share one sidebar list. Unset means no choice, so a
     *  later default can still apply. */
    experimentalUnifiedSidebar?: boolean
    /** Experimental: braille dots replace the ring on agents at work. On unless switched off;
     *  read it through newAgentLoaderEnabled. */
    experimentalNewAgentLoader?: boolean
    /** Absent until a choice is made in the Unified sidebar. */
    unifiedSidebarView?: Partial<UnifiedSidebarView>
    /** The one-time card that offers the Unified sidebar. */
    unifiedSidebarIntro?: UnifiedSidebarIntro
  } & WslDriveRuntimeAskSetting &
  WslBridgeRemovalNoticeSetting &
  WslRuntimeRetiredNoticeSetting &
  WslMoveKeptEditsSetting & {
    /** On by default: compact a long idle Claude chat before its prompt cache expires. */
    nativeChatIdleCompaction?: boolean
    /** Off by default: prepare context summaries while an agent works where supported. */
    nativeChatBackgroundCompaction?: boolean
    /** Claude chats this host starts get Claude's Artifact tool, which adds context to every request. Absent means off. */
    nativeChatClaudeArtifactTool?: boolean
    /** Main-owned: which settings settings.json decides and which changes it still lacks. */
    settingsFileState?: SettingsFileState
    /** Main sidebar only. Projects and Bots default on, Threads defaults off. */
    showProjectsSection?: boolean
    showBotsSection?: boolean
    showThreadsSection?: boolean
    /** New profiles wait for the first upgrade before showing the sidebar shortcut. */
    sidebarSectionsIntro?: SidebarSectionsIntro
    /** Ordered agents a bot chat moves to when its agent hits a usage limit; empty or absent is
     *  none. Bots follow it unless they set their own list; see readSharedFallbackEntries. */
    sharedFallbackAgents?: string[]
    /** sharedFallbackAgents with each entry's model and effort; counts only while its agents match
     *  that list, which older hosts keep reading. See readSharedFallbackEntries. */
    sharedFallbackEntries?: unknown[]
    /** Ordered agents a worker moves to on a usage limit, in the shape of sharedFallbackAgents.
     *  Null or absent until saved, when workers read the bot-chat list; see
     *  readSharedWorkerFallbackEntries. */
    sharedWorkerFallbackAgents?: string[] | null
    sharedWorkerFallbackEntries?: unknown[]
    providerAccountOrder?: ProviderAccountOrder
    pausedAccounts?: PausedAccounts
    /** When true, Orca requests local awake assertions while hook-reported agents are working. */
    keepComputerAwakeWhileAgentsRun: boolean
    /** Optional for mixed-version compatibility; the legacy boolean maps true to Auto. */
    computerAwakeMode?: ComputerAwakeMode
    /** While Keep computer awake holds, hold the display too. Off by default; Modern Standby PCs hold it regardless. */
    keepScreenOn?: boolean
  }
