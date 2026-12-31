import type { ZodType } from 'zod'
import type { GlobalSettings } from '../settings/global-settings-types'
import { HostOwnedSettingsSchema } from '../settings/host-owned-settings'
import { SettingsUpdateObject } from '../rpc-contract/client-ui/client-settings-params'
import * as Portable from '../settings/settings-file/portable-settings'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import * as V from '../settings/desktop-settings-value-checks'
import * as F from '../settings/desktop-settings-field-checks'

type SplitWords<S extends string, Acc extends string = never> = S extends `${infer H} ${infer T}`
  ? SplitWords<T, Acc | H>
  : Acc | S
const wordKeys = <const S extends string>(
  s: SplitWords<S> extends keyof GlobalSettings ? S : never
): readonly SplitWords<S>[] =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SplitWords<S> matches s.split(' ') and is constrained to keyof GlobalSettings.
  s.split(' ') as SplitWords<S>[]

type RpcOnlySettingKey = 'chatNaming' | 'hostNotifications' | 'experimentalAccountSwitching'
const RPC_ONLY_KEYS: ReadonlySet<string> = new Set(
  'chatNaming hostNotifications experimentalAccountSwitching'.split(' ')
)
type SharedRpcSettingKey = Exclude<keyof typeof SettingsUpdateObject.shape, RpcOnlySettingKey>
const isSharedRpcSettingKey = (key: string): key is SharedRpcSettingKey =>
  !RPC_ONLY_KEYS.has(key) && Object.hasOwn(SettingsUpdateObject.shape, key)

const SHARED_OVERRIDE_CHECKS: Partial<Record<SharedRpcSettingKey, F.Check>> = {
  worktreeVisibilityDefaults: F.isWorktreeVisibilityDefaults,
  disabledTuiAgents: F.arrOf(isTuiAgent),
  agentDefaultArgs: F.recordOf(isTuiAgent, V.isStr),
  agentDefaultEnv: F.recordOf(isTuiAgent, F.plainStrMap),
  prBotAuthorOverrides: F.isStrArray,
  newTabMenuLayout: F.isNewTabMenuLayout,
  floatingTerminalNewTabMenuLayout: F.isNewTabMenuLayout
}
const WRITE_SHARED = new Map<string, F.Check>([
  ...Object.entries(SHARED_OVERRIDE_CHECKS),
  ['nativeChatPromptSuggestionPredictor', F.isPromptSuggestionPredictor]
])
const READ_SHARED = new Map<string, F.Check>([
  ...Object.entries(SHARED_OVERRIDE_CHECKS),
  ['githubProjects', F.isGitHubProjectSettings],
  ['workspaceCleanupPolicy', F.isWorkspaceCleanupPolicy]
])
let zodMaps: { host: Map<string, ZodType>; update: Map<string, ZodType> } | null = null
const getZodMaps = () =>
  (zodMaps ??= {
    host: new Map<string, ZodType>(Object.entries(HostOwnedSettingsSchema.shape)),
    update: new Map<string, ZodType>(Object.entries(SettingsUpdateObject.shape))
  })

const PROTECTED_BOOL_KEYS = wordKeys(
  'floatingWorkspaceInSettings floatingTerminalDefaultedForAllUsers worktreeCardStyleInSettings workspaceBoardAvailable skillsPageAvailable orcaChatHistoryNoticeEligible agentCliAutoUpdatePromptSeen'
)
const PROTECTED_STR_ARRAY_KEYS = wordKeys(
  'disabledPlugins floatingTerminalTrustedCwds allowedUncHosts'
)
const PROTECTED_LOAD_CHECK_MAP = new Map<string, F.Check>([
  ...PROTECTED_BOOL_KEYS.map((k): [string, F.Check] => [k, V.isBool]),
  ...PROTECTED_STR_ARRAY_KEYS.map((k): [string, F.Check] => [k, F.isStrArray]),
  ...Object.entries(F.PROTECTED_CUSTOM_LOAD_CHECKS)
])
type ProtectedDesktopSettingKey =
  | (typeof PROTECTED_BOOL_KEYS)[number]
  | (typeof PROTECTED_STR_ARRAY_KEYS)[number]
  | keyof typeof F.PROTECTED_CUSTOM_LOAD_CHECKS
const PROTECTED_DESKTOP_SETTING_KEYS: ReadonlySet<string> = new Set(PROTECTED_LOAD_CHECK_MAP.keys())
const IGNORED_OBSOLETE_KEYS: ReadonlySet<string> = new Set(['terminalScrollbackBytes'])

const DESKTOP_BOOL_KEYS = [
  ...wordKeys(
    'autoRenameBranchFromWorkDefaultedOn editorRemoteJsonSchemas primarySelectionMiddleClickPaste primarySelectionMiddleClickPasteDefaultedForLinux primarySelectionMiddleClickPasteDefaultedForTerminalDefaults claudeCodeThemeSync terminalTuiScrollSensitivityDefaultedToOne terminalCursorStyleDefaultedToBlock terminalEqualizeSplitsNoticePending terminalRightClickToPaste terminalRightClickToPasteDefaultedForPlatform terminalAllowOsc52Clipboard terminalAllowOsc52ClipboardDefaultedOnForAllUsers terminalBoldBrightColors terminalColorOverridesSplit terminalLinkActionPopoverEnabled terminalMacOptionAsAltMigrated terminalJISYenToBackslash terminalHiddenViewParking terminalSshViewParking terminalHiddenDeliveryGate terminalHiddenWorktreeRetentionBudget terminalMainSideEffectAuthority terminalModelQueryAuthority terminalHiddenOutputTailReplay localAccountRuntimeDefaultedToAutoForAllUsers electronHttp1CompatibilityMode localhostWorktreeLabelsEnabled openLinksInAppPreferencePrompted rightSidebarOpenByDefault artifactsEnabled showMobileButton floatingTerminalEnabled floatingTerminalCwdMigratedToAppWorkspace browserClientHostedRemoteEnabled browserSshWorkspaceRoutingEnabled browserExtensionsEnabled browserPasswordsOfferToSave browserSuggestSignInImport browserPasswordsFillRequiresReauth browserGuestWorktreeRetentionBudget agentBrowserUseEnabled diffGuessFileEncoding promptCacheTimerEnabled claudeCopiedSystemDefaultNoticeDismissed newWorkspaceSetupOnly claudeAgentTeamsDefaultDisabledMigrated skipCodexRateLimitResetConfirm visibleTaskProvidersDefaultedForJira claudeOAuthUsageEnabled'
  ),
  ...wordKeys(
    'agentYoloDefaultsMigrated agentStateRulesLiveUpdates codexSharedServerWarning experimentalMobile mobileEmulatorEnabled experimentalPet experimentalSidekick experimentalAgentDashboardPopout experimentalAgentDashboardEverEnabled experimentalOrchestrationPanel experimentalAppRail appRailAutoHide experimentalActivityCenter experimentalAgentDashboardShowIdle experimentalAgentHibernation experimentalPluginIsolatedFrames experimentalEphemeralVms experimentalWslHosts experimentalWslHostsDefaultedOn wslHostOfferDismissed experimentalCompactWorktreeCards voiceDictationModeDefaultedToAuto minimizeToTrayOnClose showMenuBarIcon linuxTilingWindowMode geminiCliOAuthEnabled automaticUpdates checkAgentCliUpdates mobileEmulatorAndroidClipboardSync mobileEmulatorIosClipboardSync sshRemoteCliControlExistingHostsMigrated agentDefaultSurfaceChosen nativeChatMarkNewMessages nativeChatComposerMarkdown nativeChatComposerDetails nativeChatContinueInTerminalButton experimentalSharedCodexServers nativeChatAutoContinueAfterUsageLimitDefaultedOn alwaysForceDeleteWorktrees alwaysForceDeletePreservedBranches worktreeCardProjectBadge worktreeCardProjectName pluginFileTypeSuggestions pluginSystemEnabled pluginSystemDefaultedOn showPluginsButton windowBackgroundBlur skipNewHomeChatConfirm skipBotAgentSwitchConfirm skipRemoveAccessConfirm nestedWorkerMaxDepthDefaultedToFour agentWorkspaceTrustEnabled agentWorkspaceTrustExistingReposMigrated languagePackSuggestionShown uiLanguagePortugueseMigrationApplied mobilePairingRelayLocalPath experimentalBunAotRuntime experimentalBunAotRuntimeOptOut experimentalMacTerminalHostIdentity experimentalUnifiedSidebar experimentalNewAgentLoader showProjectsSection showBotsSection showThreadsSection keepComputerAwakeWhileAgentsRun keepScreenOn skipRemovePhoneConfirm'
  )
] as const
const DESKTOP_STR_KEYS = wordKeys(
  'terminalWindowsShell terminalDefaultShell httpProxyUrl httpProxyBypassRules nodeDistMirrorUrl floatingTerminalCwd opencodeSessionCookie opencodeWorkspaceId legacyOpencodeGoApiKeySupersededHash'
)
const DESKTOP_NULL_OR_STR_KEYS = wordKeys(
  'terminalWindowsWslDistro localAccountWslDistro localAgentWslDistro activeCodexManagedAccountId activeClaudeManagedAccountId agentStateRulesPath mobileEmulatorDefaultDeviceUdid androidSdkPath mobilePairingCustomAddress'
)
const DESKTOP_STR_ARRAY_KEYS = wordKeys(
  'terminalDefaultShellArgs browserSshWorkspaceRoutingDisabledTargetIds browserSshWorkspaceRoutingProbeSkippedTargetIds dismissedSkillFreshnessNudges mobilePairingCustomAddresses desktopBrowserBridgeNoticedTargetIds nativeChatHiddenMcpAppServers pluginDismissedFileTypes devPluginPaths pluginReplacementsOff perfNoticesOff wslBridgeRemovalNoticesDismissed wslDriveLegacyGitRepoIds wslRuntimeRetiredNoticeRepoIds wslMoveKeptEditsAnswered'
)

type DesktopOnlySettingKey =
  | (typeof DESKTOP_BOOL_KEYS)[number]
  | (typeof DESKTOP_STR_KEYS)[number]
  | (typeof DESKTOP_NULL_OR_STR_KEYS)[number]
  | (typeof DESKTOP_STR_ARRAY_KEYS)[number]
  | keyof typeof F.DESKTOP_CUSTOM_CHECKS
type CoveredGlobalSettingKey =
  | SharedRpcSettingKey
  | Portable.PortableSettingKey
  | ProtectedDesktopSettingKey
  | DesktopOnlySettingKey
type ExhaustiveChecks = [
  Exclude<keyof GlobalSettings, CoveredGlobalSettingKey>,
  Exclude<CoveredGlobalSettingKey, keyof GlobalSettings>,
  Extract<
    DesktopOnlySettingKey,
    SharedRpcSettingKey | Portable.PortableSettingKey | ProtectedDesktopSettingKey
  >
]
const _EXHAUSTIVE: ExhaustiveChecks extends [never, never, never] ? true : ExhaustiveChecks = true
void _EXHAUSTIVE

const DESKTOP_ONLY_CHECK_MAP = new Map<string, F.Check>([
  ...DESKTOP_BOOL_KEYS.map((k): [string, F.Check] => [k, V.isBool]),
  ...DESKTOP_STR_KEYS.map((k): [string, F.Check] => [k, V.isStr]),
  ...DESKTOP_NULL_OR_STR_KEYS.map((k): [string, F.Check] => [k, V.isNullOrStr]),
  ...DESKTOP_STR_ARRAY_KEYS.map((k): [string, F.Check] => [k, F.isStrArray]),
  ...Object.entries(F.DESKTOP_CUSTOM_CHECKS)
])

const SUPPORTED_UNDEFINED_CLEAR_KEYS: ReadonlySet<string> = new Set(
  wordKeys(
    'avatarGenerationAgent editorFontSize editorFontWeight editorLineHeight nativeChatAppearance terminalColorOverrides terminalColorOverridesLight terminalMinimumContrastRatio'
  )
)
/** Collections salvaged per-entry before load sanitization (preserving nested future keys). */
const ALREADY_SALVAGED_ON_LOAD_KEYS: ReadonlySet<string> = new Set(
  wordKeys(
    'agentCmdOverrides claudeManagedAccounts codexManagedAccounts commitMessageAi sourceControlAi voice'
  )
)
const PRE_NORMALIZED_LOAD_REPAIR_KEYS: ReadonlySet<string> = new Set(
  wordKeys(
    'workspaceDirHistory defaultTuiAgent defaultWorktreeHostId agentDefaultSurface nativeChatAppearance workspaceCleanupPolicy prBotAuthorOverrides terminalRemotePredictiveEcho terminalRemotePredictiveEchoStyle terminalDefaultShell newTabMenuLayout floatingTerminalNewTabMenuLayout terminalCustomThemes appIcon machineName nativeChatShellEnvironmentVariables defaultTaskViewPreset terminalShortcutPolicy disabledTuiAgents customAcpAgents customCliAgents openInApplications allowedUncHosts automaticAccountSwitchingByProvider pausedAccounts giteaApiBaseUrl'
  )
)

function checkSharedRpcField(key: string, value: unknown, mode: 'write' | 'read'): boolean {
  const { host, update } = getZodMaps()
  if (mode === 'read') {
    const readOverride = READ_SHARED.get(key)
    if (readOverride) {
      return readOverride(value, false)
    }
    const hostSchema = host.get(key)
    if (hostSchema) {
      return hostSchema.safeParse(value).success
    }
  } else {
    const writeCheck = WRITE_SHARED.get(key)
    if (writeCheck && !writeCheck(value, true)) {
      return false
    }
  }
  return Boolean(update.get(key)?.safeParse(value).success)
}

export function isValidGlobalSettingValue(
  key: string,
  value: unknown,
  mode: 'write' | 'read'
): boolean {
  const isShared = isSharedRpcSettingKey(key)
  const isPortable = Portable.isPortableSettingKey(key)
  if (isShared || isPortable) {
    return (
      (!isShared || checkSharedRpcField(key, value, mode)) &&
      (!isPortable || Portable.isValidPortableSetting(key, value))
    )
  }
  const desktopCheck = DESKTOP_ONLY_CHECK_MAP.get(key)
  return desktopCheck
    ? desktopCheck(value, mode === 'write')
    : mode === 'read' && Boolean(PROTECTED_LOAD_CHECK_MAP.get(key)?.(value, false))
}

const isKnownGlobalSettingKey = (key: string): boolean =>
  isSharedRpcSettingKey(key) ||
  Portable.isPortableSettingKey(key) ||
  DESKTOP_ONLY_CHECK_MAP.has(key) ||
  PROTECTED_DESKTOP_SETTING_KEYS.has(key)

/** Validates a desktop settings:set payload before any mutation, mirror or side effect. */
export function validateDesktopSettingsUpdate(input: unknown): Partial<GlobalSettings> {
  if (!V.isActualPlainObject(input)) {
    throw new Error('Invalid settings update: expected a plain object')
  }
  const admitted: Record<string, unknown> = {}
  const invalidKeys: string[] = []
  for (const [key, value] of Object.entries(input)) {
    if (PROTECTED_DESKTOP_SETTING_KEYS.has(key) || IGNORED_OBSOLETE_KEYS.has(key)) {
      continue
    }
    const ok =
      !V.isReservedPrototypeKey(key) &&
      (value === undefined
        ? SUPPORTED_UNDEFINED_CLEAR_KEYS.has(key)
        : isValidGlobalSettingValue(key, value, 'write'))
    if (ok) {
      admitted[key] = value
    } else {
      invalidKeys.push(key)
    }
  }
  if (invalidKeys.length > 0) {
    throw new Error(`Invalid settings update: ${invalidKeys.join(', ')}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every own key/value in admitted passed its typed domain validator.
  return admitted as Partial<GlobalSettings>
}

export function hasDamagedPreNormalizedSettings(raw: unknown): boolean {
  return (
    V.isActualPlainObject(raw) &&
    Object.entries(raw).some(
      ([k, v]) =>
        PRE_NORMALIZED_LOAD_REPAIR_KEYS.has(k) &&
        v !== undefined &&
        !isValidGlobalSettingValue(k, v, 'read')
    )
  )
}

export function sanitizeLoadedGlobalSettings(
  loaded: GlobalSettings,
  defaults: GlobalSettings
): { settings: GlobalSettings; repaired: boolean } {
  let repaired = false
  let next: Record<string, unknown> | null = null
  const mutable = () => (next ??= { ...loaded })
  for (const [key, value] of Object.entries(loaded)) {
    if (V.isReservedPrototypeKey(key)) {
      delete mutable()[key]
      repaired = true
    } else if (isKnownGlobalSettingKey(key) && !ALREADY_SALVAGED_ON_LOAD_KEYS.has(key)) {
      const fallback: unknown = Object.hasOwn(defaults, key)
        ? Reflect.get(defaults, key)
        : undefined
      const invalid =
        value === undefined
          ? fallback !== undefined && !SUPPORTED_UNDEFINED_CLEAR_KEYS.has(key)
          : !isValidGlobalSettingValue(key, value, 'read')
      if (invalid) {
        if (fallback !== undefined) {
          mutable()[key] = fallback
        } else {
          delete mutable()[key]
        }
        repaired = true
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: next is a shallow repair of GlobalSettings.
  return { settings: (next ?? loaded) as GlobalSettings, repaired }
}
