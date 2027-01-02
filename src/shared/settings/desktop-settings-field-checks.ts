import {
  CUSTOM_MODEL_PRICING_PROVIDERS,
  MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH,
  MAX_CUSTOM_MODEL_PRICING_ENTRIES,
  MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD
} from '../agent-usage/pricing/custom-model-pricing'
import type { GlobalSettings } from './global-settings-types'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from './host-owned-settings'
import { ORDERED_ACCOUNT_PROVIDERS } from '../agent-accounts/provider-account-order'
import * as Acp from '../acp/custom-acp-agents'
import * as Cli from '../agent-launch/custom-cli-agents'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import { ALL_TUI_AGENTS } from '../agent-launch/catalog/tui-agent-display-names'
import { isStructuredAgentId } from '../agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isAgentPermissionChoice } from '../agent-launch/permissions/tui-agent-permission-choice'
import { isAgentHookTarget } from '../agent-hook-listener/configuration/agent-hook-types'
import { parseAgentHookAdmission } from '../agent-hook-listener/configuration/agent-hook-consent'
import { AntigravityChatAuthConfigSchema } from '../agent-accounts/antigravity/antigravity-chat-auth-config'
import { AI_VAULT_SEARCH_HISTORY_DAYS_MAX as VAULT_MAX } from '../ai-vault/search/ai-vault-search-history-days'
import { APP_ICON_OPTIONS, CUSTOM_APP_ICON_ID } from '../app-lifecycle/identity/app-icon'
import { AVATAR_IMAGE_AGENTS } from '../avatar-generation/avatar-generation-contract'
import * as BM from '../browser/guest-lifecycle/browser-memory-saver'
import { arePinnedWebsitesIntact, normalizePinnedWebsites } from '../browser/pinned-websites'
import { HEX_COLOR_RE } from '../color/color-validation'
import { isAndroidGpuMode } from '../emulator/emulator-boot-settings'
import { parseExecutionHostId } from '../execution-host/execution-host'
import { GIT_DIFF_ENCODINGS } from '../git/diff/git-diff-encoding'
import { githubProjectIdentityKey } from '../github/projects/project-identity'
import { normalizeUiLanguage } from '../i18n/ui-language'
import * as NCA from '../native-chat/settings/native-chat-appearance-settings'
import { isProjectGroupingMode } from '../project/grouping/project-grouping-settings'
import { EXTERNAL_WORKTREE_VISIBILITIES } from '../repository/repo-types'
import { AI_TEXT_ACTION_IDS } from '../source-control/ai/recipes/source-control-ai-actions'
import { TERMINAL_COLOR_KEYS } from '../terminal-themes/terminal-custom-themes'
import { AUTOMATIC_UPDATE_MODES } from '../updater/automatic-update-mode'
import * as WC from '../workspace-cleanup/workspace-cleanup-policy'
import { HIDEABLE_PANE_HEADER_BUTTONS } from '../workspace-layout/pane-header-buttons'
import { BUILT_IN_WORKTREE_VISIBILITY_SOURCES } from '../worktree/visibility/visibility-source-matcher'
import { isFiniteNumber } from '../validation/finite-number'
import * as V from './desktop-settings-value-checks'
import * as G from '../validation/settings-object-guards'

export type Check = ((v: unknown, strict: boolean, st?: unknown) => boolean) & {
  salvage?: V.Salvager<unknown>
  carry?: (v: unknown, st: unknown) => unknown
}
type SplitW<S extends string, A extends string = never> = S extends `${infer H} ${infer T}`
  ? SplitW<T, A | H>
  : A | S
type TableKey<S extends string, A extends string = never> = S extends `${infer H};${infer T}`
  ? TableKey<T, A | (H extends `${infer K}>${string}` ? SplitW<K> : never)>
  : A | (S extends `${infer K}>${string}` ? SplitW<K> : never)
type Spec = Readonly<Record<string, Check>>

const isBool = (v: unknown): boolean => typeof v === 'boolean'
const isStr = (v: unknown): v is string => typeof v === 'string'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const anyKey = () => true
const words = (s: string) => s.split(' ')
function lit(x: unknown): Check {
  return (v) => v === x
}
function rng(min: number, max: number, int = false): Check {
  return (v) => isFiniteNumber(v) && (!int || Number.isInteger(v)) && v >= min && v <= max
}
function opt(c: Check): Check {
  return (v, s, st) => v === undefined || c(v, s, st)
}
function nil(c: Check): Check {
  return (v, s, st) => v === null || c(v, s, st)
}
function or(...cs: Check[]): Check {
  return (v, s, st) => cs.some((c) => c(v, s, st))
}
function arr(c: Check, keyFn?: (row: unknown) => string | undefined): Check {
  return (v, s, st) => {
    const rows = Array.isArray(st) ? st : undefined
    const byKey = s && keyFn && rows ? new Map<string, unknown>() : undefined
    if (byKey && keyFn && rows) {
      for (const r of rows) {
        const k = keyFn(r)
        if (k !== undefined) {
          byKey.set(k, r)
        }
      }
    }
    return G.denseEvery(v, (it, i) => {
      const k = byKey && keyFn ? keyFn(it) : undefined
      return c(it, s, byKey ? (k === undefined ? undefined : byKey.get(k)) : rows?.[i])
    })
  }
}
function entriesOk(v: unknown, s: boolean, st0: unknown, get: (k: string) => Check | undefined) {
  const st = V.isActualPlainObject(st0) ? st0 : undefined
  return (
    V.isActualPlainObject(v) &&
    Object.entries(v).every(([k, val]) => {
      const c = V.isReservedPrototypeKey(k) ? null : get(k)
      return (
        c !== null &&
        (c ? c(val, s, G.ownValue(st, k)) : s ? G.isOpaqueEcho(val, st, k) : G.noReservedDeep(val))
      )
    })
  )
}
function rec(keyCheck: (k: string) => boolean, valCheck: Check): Check {
  const check: Check = (v, s, st) =>
    entriesOk(v, s, st, (k) => (keyCheck(k) ? valCheck : undefined))
  check.salvage = (v) =>
    V.salvageObjectEntries(v, (k, val) =>
      !keyCheck(k)
        ? G.noReservedDeep(val)
          ? undefined
          : null
        : valCheck(val, false)
          ? undefined
          : (valCheck.salvage?.(val) ?? null)
    )
  return check
}
function obj(s: Spec): Check {
  return (v, strict, st) =>
    entriesOk(v, strict, st, (k) => G.ownValue(s, k)) &&
    V.isActualPlainObject(v) &&
    Object.entries(s).every(([k, c]) => Object.hasOwn(v, k) || c(undefined, strict))
}
const isPluginId = (v: unknown): boolean =>
  typeof v === 'string' &&
  /^plugin:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/.test(v)

const ATOMS: Record<string, Check> = {
  '*': anyKey,
  s: isStr,
  b: isBool,
  n: isFiniteNumber,
  i: isInt,
  m: (v) => isFiniteNumber(v) && v >= 0,
  ns: (v) => v === null || typeof v === 'string',
  sa: arr(isStr),
  sm: rec(anyKey, isStr),
  sb: rec(anyKey, rec(anyKey, or(isStr, isBool))),
  tc: rec(V.isOneOf(TERMINAL_COLOR_KEYS), opt(isStr)),
  hi: (v) => typeof v === 'string' && parseExecutionHostId(v) !== null,
  pi: isPluginId,
  so: (v) => V.isActualPlainObject(v) && G.noReservedDeep(v),
  t: isTuiAgent,
  t1: lit(true),
  p: V.isOneOf(AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS),
  op: V.isOneOf(ORDERED_ACCOUNT_PROVIDERS),
  sid: isStructuredAgentId,
  ht: isAgentHookTarget,
  pg: isProjectGroupingMode,
  ap: isAgentPermissionChoice,
  ag: isAndroidGpuMode,
  ev: V.isOneOf(EXTERNAL_WORKTREE_VISIBILITIES),
  bs: V.isOneOf(BUILT_IN_WORKTREE_VISIBILITY_SOURCES.map((s) => s.id)),
  sr: (v) => typeof v === 'string' && v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_-]+$/.test(v),
  ne: (v) => typeof v === 'string' && v.length > 0,
  m160: (v) => typeof v === 'string' && v.length >= 1 && v.length <= 160,
  at: nil((v) => v === 'match-terminal' || isPluginId(v)),
  et: nil((v) => v === 'light' || v === 'dark' || isPluginId(v)),
  dfe: V.isOneOf(GIT_DIFF_ENCODINGS),
  aum: V.isOneOf(AUTOMATIC_UPDATE_MODES),
  ava: V.isOneOf(AVATAR_IMAGE_AGENTS),
  phb: V.isOneOf(HIDEABLE_PANE_HEADER_BUTTONS),
  cxa: V.isCodexManagedAccount,
  cla: V.isClaudeManagedAccount,
  wca: V.isOneOf(WC.WORKSPACE_CLEANUP_INACTIVE_ACTIONS),
  wck: V.isOneOf(WC.WORKSPACE_CLEANUP_KEEP_WHEN_VALUES),
  tgb: or(
    V.isOneOf(words('none repo pr-status agent-status')),
    (v, s, st) => v === 'workspace-status' && (!s || st === v)
  )
}
const atom = (k: string): Check => {
  if (!Object.hasOwn(ATOMS, k)) {
    throw new Error(`Unknown setting check: ${k}`)
  }
  return ATOMS[k]
}
function parseRng(tok: string): Check {
  const [lo, hi] = tok.replace(/i$/, '').split('..')
  return rng(Number(lo), Number(hi), tok.endsWith('i'))
}
function parseAtom(tok: string): Check {
  if (tok.endsWith('?')) {
    return opt(parseAtom(tok.slice(0, -1)))
  }
  const a = tok.indexOf('=>')
  if (a !== -1) {
    const kc = atom(tok.slice(0, a))
    return rec((k) => kc(k, false), parseAtom(tok.slice(a + 2)))
  }
  return tok[0] === '~'
    ? nil(parseAtom(tok.slice(1)))
    : tok.includes('..')
      ? parseRng(tok)
      : tok.endsWith('[]')
        ? arr(parseAtom(tok.slice(0, -2)))
        : tok[0] === '='
          ? lit(tok.slice(1))
          : tok.includes('|')
            ? V.isOneOf(tok.split('|'))
            : atom(tok)
}
const spec = (desc: string, extra?: Spec): Check =>
  obj({
    ...extra,
    ...Object.fromEntries(
      desc ? words(desc).map((p) => [p.split(':')[0], parseAtom(p.split(':')[1])]) : []
    )
  })
export const keySet = <const S extends string>(
  s: SplitW<S> extends keyof GlobalSettings ? S : never
): ReadonlySet<string> => new Set(words(s))
const checkTable = <const S extends string>(
  s: TableKey<S> extends keyof GlobalSettings ? S : never
): Record<TableKey<S>, Check> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each entry parses `keys>rule` constrained to keyof GlobalSettings.
  Object.fromEntries(
    s.split(';').flatMap((p) => {
      const i = p.indexOf('>')
      const d = p.slice(i + 1)
      const c = d[0] === '[' ? arr(spec(d.slice(1, -1))) : d.includes(':') ? spec(d) : parseAtom(d)
      return words(p.slice(0, i)).map((k) => [k, c])
    })
  ) as Record<TableKey<S>, Check>

const mapShape = (names: readonly string[], slot: V.OpaqueShape | true): V.OpaqueShape =>
  Object.fromEntries(names.map((k) => [k, slot]))
const sw = (s: string) => mapShape(words(s), true)
const A_STR = mapShape(ALL_TUI_AGENTS, true)
const M_SEL: V.OpaqueShape = {
  selectedModelByAgent: A_STR,
  selectedModelByAgentByHost: { '*': A_STR },
  selectedThinkingByModel: { '*': true }
}
const A_MOD = mapShape(ALL_TUI_AGENTS, {
  '[]': {
    ...sw('id label defaultThinkingLevel isDefault'),
    thinkingLevels: { '[]': sw('id label') }
  }
})
const AI_COMMON: V.OpaqueShape = {
  ...sw('enabled agentId customAgentCommand'),
  ...M_SEL,
  discoveredModelsByAgent: A_MOD,
  discoveredModelsByAgentByHost: { '*': A_MOD }
}
const COMMIT_AI: V.OpaqueShape = { ...AI_COMMON, customPrompt: true }
const SOURCE_AI: V.OpaqueShape = {
  ...AI_COMMON,
  actions: V.ACTION_MAP_SHAPE,
  launchActionDefaults: V.ACTION_MAP_SHAPE,
  discoveredAtByAgentByHost: { '*': A_STR },
  instructionsByOperation: mapShape(AI_TEXT_ACTION_IDS, true),
  modelOverridesByOperation: mapShape(AI_TEXT_ACTION_IDS, M_SEL),
  prCreationDefaults: sw('draft useTemplate generateDetailsOnOpen openAfterCreate')
}
function aiKeysOk(v: unknown, sh: V.OpaqueShape, w: boolean, st: unknown): boolean {
  const it = sh['[]']
  return Array.isArray(v)
    ? it === true
      ? G.denseEvery(v, G.noReservedDeep)
      : it !== undefined &&
        G.denseEvery(v, (e, i) => aiKeysOk(e, it, w, Array.isArray(st) ? st[i] : undefined))
    : !V.isActualPlainObject(v) ||
        entriesOk(v, w, st, (k) => {
          const s = G.ownValue(sh, k) ?? sh['*']
          return s === true ? G.noReservedDeep : s && ((e, sw, p) => aiKeysOk(e, s, sw, p))
        })
}
const stripUndef = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stripUndef)
    : V.isActualPlainObject(v)
      ? Object.fromEntries(
          Object.entries(v).flatMap(([k, e]) => (e === undefined ? [] : [[k, stripUndef(e)]]))
        )
      : v
const aiCheck =
  <T>(salvage: V.Salvager<T>, shape: V.OpaqueShape, extra: string): Check =>
  (v, w, st) =>
    V.isActualPlainObject(v) &&
    aiKeysOk(v, shape, w, st) &&
    words(
      `enabled agentId selectedModelByAgent selectedThinkingByModel customAgentCommand ${extra}`
    ).every((k) => Object.hasOwn(v, k) && v[k] !== undefined) &&
    salvage(stripUndef(v))?.repaired === false
function checkAgents(
  schema: { shape: G.Obj; safeParse: (v: unknown) => { success: boolean; data?: { id: string } } },
  limit: number,
  nested?: () => Readonly<Record<string, Readonly<G.Obj>>>
): Check {
  const check: Check = (v, strict, st) => {
    const seen = new Set<string>()
    const byId = strict ? G.indexById(st) : undefined
    const sub = nested?.()
    return (
      Array.isArray(v) &&
      v.length <= limit &&
      G.denseEvery(v, (item) => {
        const sp = G.noReservedDeep(item) ? G.splitKnownKeys(item, schema.shape, sub) : null
        const p = sp ? schema.safeParse(sp.known) : null
        const id = p?.success ? p.data?.id : undefined
        return id
          ? !seen.has(id) &&
              Boolean(seen.add(id)) &&
              (!strict || G.splitMatchesStored(sp!, byId?.get(id)))
          : false
      })
    )
  }
  check.carry = (v, st) => G.carryRowsById(v, st, schema.shape, nested?.())
  return check
}
const SUB_SPECS = `en>enabled:b;wcu>enabled:b afterDays:${WC.WORKSPACE_CLEANUP_POLICY_MIN_DAYS}..${WC.WORKSPACE_CLEANUP_POLICY_MAX_DAYS}i;wci>enabled:b afterDays:${WC.WORKSPACE_CLEANUP_POLICY_MIN_DAYS}..${WC.WORKSPACE_CLEANUP_POLICY_MAX_DAYS}i action:wca;glp>host:s path:s;glr>host:s path:s lastOpenedAt:s;ghr>owner:s ownerType:organization|user number:i host:s?;ghrc>owner:s ownerType:organization|user number:i host:s? lastOpenedAt:s;ghv>viewId:s;wcs>id:sr rootPath:ne;wsp>builtIn:bs=>ev? custom:sr=>ev?;hso>displayLabel:s? terminalRemotePredictiveEcho:auto|always|off?;alc>model:s? options:sm?;wah>distro:s previousWslDistro:ns;pr0>name:s address:s;hp>id:ns by:person|automatic keep:t1?;rs>host:ns wsl:*=>ns hostPick:hp?;so2>model:s? valuesByModel:sb?;ncso>model:s? valuesByModel:sb? interactive:so2? interactiveByAccount:*=>so2?`
for (const p of SUB_SPECS.split(';')) {
  ATOMS[p.slice(0, p.indexOf('>'))] = spec(p.slice(p.indexOf('>') + 1))
}
const cmdScope = opt(or(spec('type:=global'), spec('type:=repo repoId:s')))
const isAgentCmd = spec('id:s label:s action:=agent-prompt prompt:s agent:t', { scope: cmdScope })
const isShellCmd = spec('id:s label:s action:=terminal-command? command:s appendEnter:b', {
  scope: cmdScope
})
const ghProjectKey = (r: unknown): string | undefined => {
  if (!V.isActualPlainObject(r)) {
    return undefined
  }
  const { owner, ownerType, number, host } = r
  return isStr(owner) &&
    (ownerType === 'organization' || ownerType === 'user') &&
    isInt(number) &&
    (host === undefined || isStr(host))
    ? githubProjectIdentityKey({ owner, ownerType, number, host })
    : undefined
}
export const SHARED_RPC_CHECKS: Partial<Record<keyof GlobalSettings, Check>> = {
  ...checkTable(
    'newTabMenuLayout>order:sa hidden:sa;floatingTerminalNewTabMenuLayout>order:sa hidden:sa;disabledTuiAgents>t[];agentDefaultArgs>t=>s;agentDefaultEnv>t=>sm;prBotAuthorOverrides>sa;automaticAccountSwitchingByProvider>p=>b;worktreeVisibilityDefaults>external:ev? customSources:wcs[]? sourcePreferences:wsp?;workspaceCleanupPolicy>botWorkspaces:en? merged:en automationRuns:en orchestrationWorkers:en unchanged:wcu inactive:wci keepWhen:wck'
  ),
  githubProjects: spec('lastViewByProject:*=>ghv activeProject:~ghr', {
    pinned: arr(ATOMS.ghr, ghProjectKey),
    recent: arr(ATOMS.ghrc, ghProjectKey)
  }),
  nativeChatPromptSuggestionPredictor: or(
    spec('mode:=auto'),
    spec('mode:=agent agentId:t model:m160?')
  ),
  customAcpAgents: checkAgents(
    Acp.customAcpAgentConfigSchema,
    Acp.CUSTOM_ACP_AGENT_LIMIT,
    Acp.customAcpAgentNestedShapes
  ),
  customCliAgents: checkAgents(Cli.customCliAgentConfigSchema, Cli.MAX_CUSTOM_CLI_AGENTS)
}
export const READ_ONLY_SHARED_CHECKS = checkTable('providerAccountOrder>op=>sa')
/** Main-owned protected keys ignored on desktop settings:set, validated on load. */
export const PROT_CHECKS = {
  ...checkTable(
    'floatingWorkspaceInSettings floatingTerminalDefaultedForAllUsers worktreeCardStyleInSettings workspaceBoardAvailable skillsPageAvailable orcaChatHistoryNoticeEligible agentCliAutoUpdatePromptSeen>b;disabledPlugins floatingTerminalTrustedCwds allowedUncHosts>sa;pluginConsents>sm;pluginExternalHostGrants>*=>sa;telemetry>so;activeRuntimeEnvironmentId>ns;settingsFileState>governed:sa pending:*=>so paused:t1?;accountCooldowns accountFallbackCooldowns>p=>*=>n;automaticAccountSwitchHandledCuts>p=>sa;automaticAccountSwitchFloors>p=>n;automaticAccountSwitchHistory>p=>so'
  ),
  antigravityChatAuth: (v) =>
    ATOMS.so(v, false) && AntigravityChatAuthConfigSchema.safeParse(v).success,
  agentHookAdmission: or(
    (v) => parseAgentHookAdmission(v) !== undefined,
    spec('state:candidate|new', { version: lit(1) }),
    spec('state:=new', { version: lit(2) })
  ),
  agentCliAutoUpdateDefault: or(lit('on'), spec('installedVersion:s startsAt:n'))
} as const satisfies Partial<Record<keyof GlobalSettings, Check>>

const pricingIdentifier: Check = (v) =>
  isStr(v) && v.trim().length > 0 && v.length <= MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH
const pricingRate = rng(0, MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD)
const pricingEntries = arr(
  obj({
    modelId: pricingIdentifier,
    provider: V.isOneOf([...CUSTOM_MODEL_PRICING_PROVIDERS]),
    endpoint: opt(pricingIdentifier),
    inputPerMillionUsd: pricingRate,
    outputPerMillionUsd: pricingRate,
    cacheReadPerMillionUsd: opt(pricingRate),
    cacheWritePerMillionUsd: opt(pricingRate)
  })
)

export const DESK_CHECKS = {
  customModelPricing: (v, strict, stored) =>
    Array.isArray(v) &&
    v.length <= MAX_CUSTOM_MODEL_PRICING_ENTRIES &&
    pricingEntries(v, strict, stored),
  ...checkTable(
    `autoRenameBranchFromWorkDefaultedOn editorRemoteJsonSchemas primarySelectionMiddleClickPaste primarySelectionMiddleClickPasteDefaultedForLinux primarySelectionMiddleClickPasteDefaultedForTerminalDefaults claudeCodeThemeSync terminalTuiScrollSensitivityDefaultedToOne terminalCursorStyleDefaultedToBlock terminalEqualizeSplitsNoticePending terminalRightClickToPaste terminalRightClickToPasteDefaultedForPlatform terminalAllowOsc52Clipboard terminalAllowOsc52ClipboardDefaultedOnForAllUsers terminalBoldBrightColors terminalColorOverridesSplit terminalLinkActionPopoverEnabled terminalMacOptionAsAltMigrated terminalJISYenToBackslash terminalHiddenViewParking terminalSshViewParking terminalHiddenDeliveryGate terminalHiddenWorktreeRetentionBudget terminalMainSideEffectAuthority terminalModelQueryAuthority terminalHiddenOutputTailReplay localAccountRuntimeDefaultedToAutoForAllUsers electronHttp1CompatibilityMode localhostWorktreeLabelsEnabled openLinksInAppPreferencePrompted rightSidebarOpenByDefault artifactsEnabled showMobileButton floatingTerminalEnabled floatingTerminalCwdMigratedToAppWorkspace browserClientHostedRemoteEnabled browserSshWorkspaceRoutingEnabled browserExtensionsEnabled browserPasswordsOfferToSave browserSuggestSignInImport browserPasswordsFillRequiresReauth browserGuestWorktreeRetentionBudget agentBrowserUseEnabled diffGuessFileEncoding promptCacheTimerEnabled claudeCopiedSystemDefaultNoticeDismissed newWorkspaceSetupOnly claudeAgentTeamsDefaultDisabledMigrated skipCodexRateLimitResetConfirm visibleTaskProvidersDefaultedForJira claudeOAuthUsageEnabled agentYoloDefaultsMigrated agentStateRulesLiveUpdates codexSharedServerWarning experimentalMobile mobileEmulatorEnabled experimentalPet experimentalSidekick experimentalAgentDashboardPopout experimentalAgentDashboardEverEnabled experimentalOrchestrationPanel experimentalAppRail appRailAutoHide experimentalActivityCenter experimentalAgentDashboardShowIdle experimentalAgentHibernation experimentalPluginIsolatedFrames experimentalEphemeralVms experimentalWslHosts experimentalWslHostsDefaultedOn wslHostOfferDismissed experimentalCompactWorktreeCards voiceDictationModeDefaultedToAuto voiceModelUnloadDefaultedToFive minimizeToTrayOnClose showMenuBarIcon linuxTilingWindowMode geminiCliOAuthEnabled automaticUpdates checkAgentCliUpdates mobileEmulatorAndroidClipboardSync mobileEmulatorIosClipboardSync sshRemoteCliControlExistingHostsMigrated agentDefaultSurfaceChosen nativeChatMarkNewMessages nativeChatComposerMarkdown nativeChatComposerDetails nativeChatContinueInTerminalButton paneHeaderOverflowMigrated experimentalSharedCodexServers nativeChatAutoContinueAfterUsageLimitDefaultedOn alwaysForceDeleteWorktrees alwaysForceDeletePreservedBranches worktreeCardProjectBadge worktreeCardProjectName pluginFileTypeSuggestions pluginSystemEnabled pluginSystemDefaultedOn showPluginsButton windowBackgroundBlur skipNewHomeChatConfirm skipBotAgentSwitchConfirm skipRemoveAccessConfirm nestedWorkerMaxDepthDefaultedToFour agentWorkspaceTrustEnabled agentWorkspaceTrustExistingReposMigrated languagePackSuggestionShown uiLanguagePortugueseMigrationApplied mobilePairingRelayLocalPath experimentalBunAotRuntime experimentalBunAotRuntimeOptOut experimentalUnifiedSidebar experimentalNewAgentLoader showProjectsSection showBotsSection showThreadsSection keepComputerAwakeWhileAgentsRun keepScreenOn skipRemovePhoneConfirm>b;terminalWindowsShell terminalDefaultShell httpProxyUrl httpProxyBypassRules nodeDistMirrorUrl floatingTerminalCwd opencodeSessionCookie opencodeWorkspaceId legacyOpencodeGoApiKeySupersededHash>s;terminalWindowsWslDistro localAccountWslDistro localAgentWslDistro activeCodexManagedAccountId activeClaudeManagedAccountId agentStateRulesPath mobileEmulatorDefaultDeviceUdid androidSdkPath mobilePairingCustomAddress>ns;terminalDefaultShellArgs browserSshWorkspaceRoutingDisabledTargetIds browserSshWorkspaceRoutingProbeSkippedTargetIds dismissedSkillFreshnessNudges mobilePairingCustomAddresses desktopBrowserBridgeNoticedTargetIds nativeChatHiddenMcpAppServers pluginDismissedFileTypes devPluginPaths pluginReplacementsOff perfNoticesOff wslBridgeRemovalNoticesDismissed wslDriveLegacyGitRepoIds wslRuntimeRetiredNoticeRepoIds wslMoveKeptEditsAnswered>sa;experimentalSharedCodexServersUserSet>t1;leftSidebarAppearanceMode>default|match-terminal|tinted;terminalFontWeightWindowsRegular>notice-pending|done;terminalGpuAcceleration>auto|on|off;claudeCodeThemeSyncOffer>pending|settled;localAccountRuntime>auto|host|wsl;localAgentRuntime>host|wsl;terminalWindowsPowerShellImplementation>auto|powershell.exe|pwsh.exe;claudeAgentTeamsMode>off|in-process|native-panes-shim;browserProfileScope>shared|repo|worktree;floatingTerminalTriggerLocation>floating-button|status-bar;terminalMacOptionAsAlt>auto|true|false|left|right;mobilePairingConnectionMode>automatic|local-only;experimentalAgentDashboardMode>in-window|popout;terminalRemotePredictiveEcho>auto|always|off;terminalRemotePredictiveEchoStyle>underline|dim|none;agentCliUpdateMode>off|remind|auto;mobileEmulatorOpeningMode>last-used|ask|specific;nativeChatSendShortcut>enter|mod-enter|shift-enter;nativeChatEscapeToStop>stop|confirm|ignore;claudeAccountSwitchRunningSessions antigravityAccountSwitchRunningSessions>ask|restart|keep;openLinksInAppPlacement>split|tab;pluginUpdatePolicy>auto|manual;windowMaterial>off|translucent|blur;editorKeybindings>default|vim;tabSwitchKeybindingSeed searchKeybindingSeed nonMacSearchKeybindingSeed>pending|done|legacy;agentHookPrompt>never|all;unifiedSidebarIntro>preview|dismissed;computerAwakeMode>on|off|auto;mobileAutoRestoreFitMs>~m;agentHibernationIdleMs>m;generatedAvatarDescriptions>sm;themeBeforePlugin>~system|dark|light;defaultWorktreeHostId>~hi;pluginAppTheme pluginIconTheme>~pi;pluginAppThemeLight pluginAppThemeDark>at;editorThemeLight editorThemeDark>et;terminalColorOverrides terminalColorOverridesLight>tc;mobilePairingInterface runtimePairingInterface>~pr0;activeCodexManagedAccountIdsByRuntime activeClaudeManagedAccountIdsByRuntime>rs;terminalQuickCommandsUnavailable>so[];nativeChatProviders>sid=>b;browserDefaultProfileIdByHostId>hi=>s;agentCmdOverrides>t=>s;keybindings>*=>sa;hostSettingOverrides>hi=>hso;nativeChatSessionOptions>*=>ncso;agentLaunchChoices>t=>alc;gitlabProjects>pinned:glp[] recent:glr[];aiVaultSearch>enabled:b historyDays:~1..${VAULT_MAX}i;wslDriveRuntimeAsk>notNowUntil:n? answeredProjectIds:sa? globalDefaultDeclined:b? accountHold:wah?;notifications>enabled:b? agentTaskComplete:b? agentNeedsInput:b? terminalBell:b? suppressWhenFocused:b? notifyHiddenWorkspaces:b? dockUnreadBadge:b? customSoundId:system|none|two-tone|bong|thump|blip|sonar|blop|ding|clack|beep|custom? customSoundPath:ns? customSoundVolume:0..100? mutedNotificationSourceIds:hi[]?;diffFileEncoding>dfe;automaticUpdateMode>aum;projectGroupingMode>pg;projectGroupingOverrides>*=>pg;mobileEmulatorAndroidGpu>ag;agentPermissionDefault>ap;agentPermissionOverrides>t=>ap;avatarGenerationAgent>ava;agentHookConsent>ht=>granted|declined;codexManagedAccounts>cxa[];claudeManagedAccounts>cla[];paneHeaderHiddenButtons>phb[];paneHeaderPinnedButtons>phb[];mobileEmulatorRecentDevices>[id:s name:s lastUsedAt:s backend:ios|android kind:avd|device];terminalPluginPalettes>[id:pi colors:tc];workspaceDirHistory>[path:s nestWorkspaces:b];terminalCustomThemes>[id:s name:s importedAt:s source:warp|ghostty|manual mode:dark|light|unknown terminal:tc sourceLabel:s? unsupportedFeatures:sa?];openInApplications>[id:s label:s command:s];codexSessionSourceHome>host:s? wsl:sm?;threadRowDisplay>projectBadge:b? workspaceName:b? projectName:b? agentIcon:b? timestamp:b? status:b?;bunAotRolloutEnrolledChannels>next:b? stable:b?;leftSidebarTintOpacity>0..1;updateDelayDays>0..90i;browserMemorySaverHours>${BM.MIN_BROWSER_MEMORY_SAVER_HOURS}..${BM.MAX_BROWSER_MEMORY_SAVER_HOURS};nativeChatAppearance>fontFamily:s? width:comfortable|wide|full? matchTerminalInterface:b? contrast:50..150? fontSize:${NCA.MIN_NATIVE_CHAT_FONT_SIZE}..${NCA.MAX_NATIVE_CHAT_FONT_SIZE}? codeFontSize:${NCA.MIN_NATIVE_CHAT_CODE_FONT_SIZE}..${NCA.MAX_NATIVE_CHAT_CODE_FONT_SIZE}? lineHeight:${NCA.MIN_NATIVE_CHAT_LINE_HEIGHT}..${NCA.MAX_NATIVE_CHAT_LINE_HEIGHT}?;unifiedSidebarView>workspaces:b? showProjectsSection:b? plainTerminals:b? closedThreads:b? reviews:b? workspaceName:b? projectName:b? agentIcon:b? timestamp:b? status:b? newChatsStartIn:last|new? threadGroupBy:tgb?`
  ),
  leftSidebarTintColor: (v) => typeof v === 'string' && HEX_COLOR_RE.test(v.trim()),
  appIcon: V.isOneOf([...APP_ICON_OPTIONS.map((o) => o.id), CUSTOM_APP_ICON_ID]),
  localWindowsRuntimeDefault: or(spec('kind:=windows-host'), spec('kind:=wsl distro:ns')),
  promptCacheTtlMs: or(lit(300_000), lit(3_600_000)),
  sidebarSectionsIntro: or(
    V.isOneOf(words('new ready dismissed preview restore restore-without-bots')),
    spec('version:s'),
    obj({ undo: spec('showProjectsSection:b? showBotsSection:b? showThreadsSection:b?') })
  ),
  uiLanguageBeforePlugin: nil((v) => typeof v === 'string' && normalizeUiLanguage(v) === v),
  pinnedWebsites: Object.assign((v: unknown) => arePinnedWebsitesIntact(v), {
    salvage: (v: unknown) => ({ value: normalizePinnedWebsites(v), repaired: true })
  }),
  managedAccountDisplayNames: rec((k) => ATOMS.op(k, false), opt(ATOMS.sm)),
  terminalQuickCommands: arr(
    (v, s, st) =>
      V.isActualPlainObject(v) && (v.action === 'agent-prompt' ? isAgentCmd : isShellCmd)(v, s, st)
  ),
  commitMessageAi: aiCheck(V.salvageCommitMessageAiFields, COMMIT_AI, 'customPrompt'),
  sourceControlAi: aiCheck(V.salvageSourceControlAiFields, SOURCE_AI, 'instructionsByOperation'),
  voice: obj({ ...V.VOICE_FIELD_CHECKS, dictationTerms: opt(arr(obj(V.DICTATION_TERM_SPEC))) })
} as const satisfies Partial<Record<keyof GlobalSettings, Check>>
