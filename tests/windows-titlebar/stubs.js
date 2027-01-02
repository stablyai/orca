// Keep App's chrome layout and caption decisions, without starting workspace services.
const empty = () => null
const passthrough = ({ children }) => children
export {
  empty as default,
  empty as Toaster,
  empty as BrowserWebAuthnAccountDialog,
  empty as BrowserExtensionInstallDialog,
  empty as BrowserPagePrompts,
  empty as SkillFreshnessNudge,
  empty as UnreadDockBadgeSync,
  empty as AppBackgroundServices,
  empty as AppRootSurfaces,
  empty as SpaceWindowStatePublisher,
  empty as PlainSshTerminalPanels,
  empty as PluginShotReplayMount,
  empty as PluginUpdateReviewHost,
  empty as AddToChatPointMenuHost,
  empty as ManagedSignInGate,
  empty as ManagedSignInGateHost,
  empty as MemberRefusalLine,
  empty as TitleBarOverlaySync,
  empty as ActivityTitlebarControls,
  empty as isWebClientLocation,
  empty as supportsUnreadIconBadge,
  empty as isManagedAuthBlocked,
  empty as useAppSessionPersistence,
  empty as useAppShellServices,
  empty as useAppStartupHydration,
  empty as useDocumentAppearance,
  empty as useGlobalKeybindings,
  empty as usePersistedUIWriter,
  empty as useRuntimeGraphSync,
  empty as useWindowVisibilityEffects,
  empty as runWslMoveRendererStoreRewrites,
  empty as runWslDriveUncRendererStoreRewrites,
  empty as useOptionalShortcutLabel,
  empty as useShortcutLabel,
  empty as canGoBackWorktreeHistory,
  empty as canGoForwardWorktreeHistory,
  empty as showWorkspaceListThen,
  empty as selectAppRailVisible,
  empty as useBotForWorkspace,
  empty as useBotNeedsYouCount,
  empty as useBotNow,
  passthrough as ConfirmationDialogProvider,
  passthrough as LinkRoutingPreferenceDialogProvider,
  passthrough as LazyBackgroundService
}
export function startNativeChatDraftLoad() {}
export function installActiveWorktreeRemovalSuccessor() {}
export function recordRendererCrashBreadcrumb() {}
export const useShortcutKeyComboDetails = () => []
export const useFloatingWorkspacePanel = () => ({})
export const useOnboardingAndFeatureTips = () => ({})
const state = { activePendingCreationId: null, pendingWorktreeCreations: {} }
export const useAppStore = (select) => select(state)
export const useAppStoreKey = (key, select = (value) => value) => select(state[key])
export const appStoreActions = {}
export const useTranslate = () => (_, fallback) => fallback
export const isMainWindow = () => true
export const useAppChromeLayout = () => ({
  leftTitlebarChromeLayout: {},
  collapsedSidebarHeaderWidth: 0,
  activeView: 'terminal',
  showSidebar: true,
  workspaceChromeActive: true,
  showRightSidebarControls: true
})
export const lazyWithRetry = () => empty
export const RightSidebar = Object.assign(() => null, { preload: () => {} })
export {
  empty as ContextMenu,
  empty as ContextMenuTrigger,
  empty as ContextMenuItem,
  empty as ContextMenuContent
}
