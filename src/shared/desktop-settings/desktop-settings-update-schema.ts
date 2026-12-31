import type { GlobalSettings } from '../settings/global-settings-types'
import { HostOwnedSettingsSchema } from '../settings/host-owned-settings'
import { SettingsUpdateObject } from '../rpc-contract/client-ui/client-settings-params'
import * as Portable from '../settings/settings-file/portable-settings'
import * as V from '../settings/desktop-settings-value-checks'
import * as G from '../validation/settings-object-guards'
import * as F from '../settings/desktop-settings-field-checks'

type RpcOnlyKey = 'chatNaming' | 'hostNotifications' | 'experimentalAccountSwitching'
const RPC_ONLY = new Set('chatNaming hostNotifications experimentalAccountSwitching'.split(' '))
type SharedRpcKey = Exclude<keyof typeof SettingsUpdateObject.shape, RpcOnlyKey>
const isSharedRpcKey = (k: string): k is SharedRpcKey =>
  !RPC_ONLY.has(k) && Object.hasOwn(SettingsUpdateObject.shape, k)
const own = <T>(rec: Readonly<Record<string, T>>, k: string): T | undefined =>
  Object.hasOwn(rec, k) ? rec[k] : undefined

const PROT_CHECKS = {
  ...F.keyMap(
    'floatingWorkspaceInSettings floatingTerminalDefaultedForAllUsers worktreeCardStyleInSettings workspaceBoardAvailable skillsPageAvailable orcaChatHistoryNoticeEligible agentCliAutoUpdatePromptSeen',
    F.isBool
  ),
  ...F.keyMap('disabledPlugins floatingTerminalTrustedCwds allowedUncHosts', F.isStrArray),
  ...F.PROTECTED_CUSTOM_LOAD_CHECKS
} as const satisfies Partial<Record<keyof GlobalSettings, F.Check>>
const IGNORED_KEYS = new Set(['terminalScrollbackBytes'])

const DESK_CHECKS = {
  ...F.keyMap(
    'autoRenameBranchFromWorkDefaultedOn editorRemoteJsonSchemas primarySelectionMiddleClickPaste primarySelectionMiddleClickPasteDefaultedForLinux primarySelectionMiddleClickPasteDefaultedForTerminalDefaults claudeCodeThemeSync terminalTuiScrollSensitivityDefaultedToOne terminalCursorStyleDefaultedToBlock terminalEqualizeSplitsNoticePending terminalRightClickToPaste terminalRightClickToPasteDefaultedForPlatform terminalAllowOsc52Clipboard terminalAllowOsc52ClipboardDefaultedOnForAllUsers terminalBoldBrightColors terminalColorOverridesSplit terminalLinkActionPopoverEnabled terminalMacOptionAsAltMigrated terminalJISYenToBackslash terminalHiddenViewParking terminalSshViewParking terminalHiddenDeliveryGate terminalHiddenWorktreeRetentionBudget terminalMainSideEffectAuthority terminalModelQueryAuthority terminalHiddenOutputTailReplay localAccountRuntimeDefaultedToAutoForAllUsers electronHttp1CompatibilityMode localhostWorktreeLabelsEnabled openLinksInAppPreferencePrompted rightSidebarOpenByDefault artifactsEnabled showMobileButton floatingTerminalEnabled floatingTerminalCwdMigratedToAppWorkspace browserClientHostedRemoteEnabled browserSshWorkspaceRoutingEnabled browserExtensionsEnabled browserPasswordsOfferToSave browserSuggestSignInImport browserPasswordsFillRequiresReauth browserGuestWorktreeRetentionBudget agentBrowserUseEnabled diffGuessFileEncoding promptCacheTimerEnabled claudeCopiedSystemDefaultNoticeDismissed newWorkspaceSetupOnly claudeAgentTeamsDefaultDisabledMigrated skipCodexRateLimitResetConfirm visibleTaskProvidersDefaultedForJira claudeOAuthUsageEnabled agentYoloDefaultsMigrated agentStateRulesLiveUpdates codexSharedServerWarning experimentalMobile mobileEmulatorEnabled experimentalPet experimentalSidekick experimentalAgentDashboardPopout experimentalAgentDashboardEverEnabled experimentalOrchestrationPanel experimentalAppRail appRailAutoHide experimentalActivityCenter experimentalAgentDashboardShowIdle experimentalAgentHibernation experimentalPluginIsolatedFrames experimentalEphemeralVms experimentalWslHosts experimentalWslHostsDefaultedOn wslHostOfferDismissed experimentalCompactWorktreeCards voiceDictationModeDefaultedToAuto minimizeToTrayOnClose showMenuBarIcon linuxTilingWindowMode geminiCliOAuthEnabled automaticUpdates checkAgentCliUpdates mobileEmulatorAndroidClipboardSync mobileEmulatorIosClipboardSync sshRemoteCliControlExistingHostsMigrated agentDefaultSurfaceChosen nativeChatMarkNewMessages nativeChatComposerMarkdown nativeChatComposerDetails nativeChatContinueInTerminalButton experimentalSharedCodexServers nativeChatAutoContinueAfterUsageLimitDefaultedOn alwaysForceDeleteWorktrees alwaysForceDeletePreservedBranches worktreeCardProjectBadge worktreeCardProjectName pluginFileTypeSuggestions pluginSystemEnabled pluginSystemDefaultedOn showPluginsButton windowBackgroundBlur skipNewHomeChatConfirm skipBotAgentSwitchConfirm skipRemoveAccessConfirm nestedWorkerMaxDepthDefaultedToFour agentWorkspaceTrustEnabled agentWorkspaceTrustExistingReposMigrated languagePackSuggestionShown uiLanguagePortugueseMigrationApplied mobilePairingRelayLocalPath experimentalBunAotRuntime experimentalBunAotRuntimeOptOut experimentalMacTerminalHostIdentity experimentalUnifiedSidebar experimentalNewAgentLoader showProjectsSection showBotsSection showThreadsSection keepComputerAwakeWhileAgentsRun keepScreenOn skipRemovePhoneConfirm',
    F.isBool
  ),
  ...F.keyMap(
    'terminalWindowsShell terminalDefaultShell httpProxyUrl httpProxyBypassRules nodeDistMirrorUrl floatingTerminalCwd opencodeSessionCookie opencodeWorkspaceId legacyOpencodeGoApiKeySupersededHash',
    F.isStr
  ),
  ...F.keyMap(
    'terminalWindowsWslDistro localAccountWslDistro localAgentWslDistro activeCodexManagedAccountId activeClaudeManagedAccountId agentStateRulesPath mobileEmulatorDefaultDeviceUdid androidSdkPath mobilePairingCustomAddress',
    F.isNullOrStr
  ),
  ...F.keyMap(
    'terminalDefaultShellArgs browserSshWorkspaceRoutingDisabledTargetIds browserSshWorkspaceRoutingProbeSkippedTargetIds dismissedSkillFreshnessNudges mobilePairingCustomAddresses desktopBrowserBridgeNoticedTargetIds nativeChatHiddenMcpAppServers pluginDismissedFileTypes devPluginPaths pluginReplacementsOff perfNoticesOff wslBridgeRemovalNoticesDismissed wslDriveLegacyGitRepoIds wslRuntimeRetiredNoticeRepoIds wslMoveKeptEditsAnswered',
    F.isStrArray
  ),
  ...F.DESKTOP_CUSTOM_CHECKS
} as const satisfies Partial<Record<keyof GlobalSettings, F.Check>>

type Covered =
  | SharedRpcKey
  | Portable.PortableSettingKey
  | keyof typeof PROT_CHECKS
  | keyof typeof DESK_CHECKS
const _EXHAUSTIVE: [
  Exclude<keyof GlobalSettings, Covered>,
  Exclude<Covered, keyof GlobalSettings>,
  Extract<
    keyof typeof DESK_CHECKS,
    SharedRpcKey | Portable.PortableSettingKey | keyof typeof PROT_CHECKS
  >
] extends [never, never, never]
  ? true
  : never = true
void _EXHAUSTIVE

const CLEARABLE = F.keySet(
  'avatarGenerationAgent editorFontSize editorFontWeight editorLineHeight nativeChatAppearance terminalColorOverrides terminalColorOverridesLight terminalMinimumContrastRatio'
)
const ALREADY_SALVAGED = F.keySet(
  'agentCmdOverrides claudeManagedAccounts codexManagedAccounts commitMessageAi sourceControlAi voice'
)
const PRE_NORMALIZED = F.keySet(
  'workspaceDirHistory defaultTuiAgent defaultWorktreeHostId agentDefaultSurface nativeChatAppearance workspaceCleanupPolicy prBotAuthorOverrides terminalRemotePredictiveEcho terminalRemotePredictiveEchoStyle terminalDefaultShell newTabMenuLayout floatingTerminalNewTabMenuLayout terminalCustomThemes appIcon machineName nativeChatShellEnvironmentVariables defaultTaskViewPreset terminalShortcutPolicy disabledTuiAgents customAcpAgents customCliAgents openInApplications allowedUncHosts automaticAccountSwitchingByProvider pausedAccounts giteaApiBaseUrl'
)

const loadedCheck = (k: string): F.Check | undefined =>
  own(F.READ_ONLY_SHARED_CHECKS, k) ??
  own(F.SHARED_RPC_CHECKS, k) ??
  own(DESK_CHECKS, k) ??
  own(PROT_CHECKS, k)

type Parser = { safeParse: (x: unknown) => { success: boolean } }
const isParser = (x: unknown): x is Parser =>
  typeof x === 'object' && x !== null && 'safeParse' in x && typeof x.safeParse === 'function'
function checkSharedRpc(k: string, v: unknown, mode: 'write' | 'read', st?: unknown): boolean {
  const fn =
    mode === 'read'
      ? (own(F.READ_ONLY_SHARED_CHECKS, k) ?? own(F.SHARED_RPC_CHECKS, k))
      : own(F.SHARED_RPC_CHECKS, k)
  if (fn) {
    return fn(v, mode === 'write', st)
  }
  const src =
    mode === 'read' && Object.hasOwn(HostOwnedSettingsSchema.shape, k)
      ? HostOwnedSettingsSchema.shape
      : SettingsUpdateObject.shape
  const parser = Object.hasOwn(src, k) ? Reflect.get(src, k) : undefined
  return G.noReservedDeep(v) && isParser(parser) && parser.safeParse(v).success
}

export function isValidGlobalSettingValue(
  k: string,
  v: unknown,
  mode: 'write' | 'read',
  st?: unknown
): boolean {
  const isPort = Portable.isPortableSettingKey(k)
  if (isPort && !Portable.isValidPortableSetting(k, v)) {
    return false
  }
  return isSharedRpcKey(k)
    ? checkSharedRpc(k, v, mode, st)
    : isPort ||
        (own(DESK_CHECKS, k)?.(v, mode === 'write', st) ??
          (mode === 'read' && Boolean(own(PROT_CHECKS, k)?.(v, false))))
}

/** Validates a desktop settings:set payload before any mutation, mirror or side effect. */
export function validateDesktopSettingsUpdate(
  input: unknown,
  current?: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  if (!V.isActualPlainObject(input)) {
    throw new Error('Invalid settings update: expected a plain object')
  }
  const admitted: Record<string, unknown> = {}
  const invalid: string[] = []
  for (const [k, v] of Object.entries(input)) {
    if (Object.hasOwn(PROT_CHECKS, k) || IGNORED_KEYS.has(k)) {
      continue
    }
    const st = current && Object.hasOwn(current, k) ? Reflect.get(current, k) : undefined
    const ok =
      !V.isReservedPrototypeKey(k) &&
      (v === undefined ? CLEARABLE.has(k) : isValidGlobalSettingValue(k, v, 'write', st))
    if (ok) {
      admitted[k] = v
    } else {
      invalid.push(k)
    }
  }
  if (invalid.length > 0) {
    throw new Error(`Invalid settings update: ${invalid.join(', ')}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every own key/value in admitted passed its typed domain validator.
  return admitted as Partial<GlobalSettings>
}

export const hasDamagedPreNormalizedSettings = (raw: unknown): boolean =>
  V.isActualPlainObject(raw) &&
  Object.entries(raw).some(
    ([k, v]) => PRE_NORMALIZED.has(k) && v !== undefined && !isValidGlobalSettingValue(k, v, 'read')
  )

export function sanitizeLoadedGlobalSettings(
  loaded: GlobalSettings,
  defaults: GlobalSettings
): { settings: GlobalSettings; repaired: boolean } {
  let repaired = false
  let next: Record<string, unknown> | null = null
  const mut = () => (next ??= { ...loaded })
  for (const [k, v] of Object.entries(loaded)) {
    const known =
      isSharedRpcKey(k) ||
      Portable.isPortableSettingKey(k) ||
      Object.hasOwn(DESK_CHECKS, k) ||
      Object.hasOwn(PROT_CHECKS, k)
    const fb: unknown = Object.hasOwn(defaults, k) ? Reflect.get(defaults, k) : undefined
    const bad =
      V.isReservedPrototypeKey(k) ||
      (known &&
        !ALREADY_SALVAGED.has(k) &&
        (v === undefined
          ? fb !== undefined && !CLEARABLE.has(k)
          : !isValidGlobalSettingValue(k, v, 'read')))
    if (!bad) {
      continue
    }
    const salv =
      !V.isReservedPrototypeKey(k) && v !== undefined ? loadedCheck(k)?.salvage?.(v) : null
    const rep =
      salv && (!Portable.isPortableSettingKey(k) || Portable.isValidPortableSetting(k, salv.value))
        ? salv.value
        : V.isReservedPrototypeKey(k)
          ? undefined
          : fb
    if (rep !== undefined) {
      mut()[k] = rep
    } else {
      delete mut()[k]
    }
    repaired = true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: next is a shallow repair of GlobalSettings.
  return { settings: (next ?? loaded) as GlobalSettings, repaired }
}
