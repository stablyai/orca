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
import {
  MAX_BROWSER_MEMORY_SAVER_HOURS as BM_MAX,
  MIN_BROWSER_MEMORY_SAVER_HOURS as BM_MIN
} from '../browser/guest-lifecycle/browser-memory-saver'
import { HEX_COLOR_RE } from '../color/color-validation'
import { isAndroidGpuMode } from '../emulator/emulator-boot-settings'
import { parseExecutionHostId } from '../execution-host/execution-host'
import { GIT_DIFF_ENCODINGS } from '../git/diff/git-diff-encoding'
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
}
type SplitW<S extends string, A extends string = never> = S extends `${infer H} ${infer T}`
  ? SplitW<T, A | H>
  : A | S
type TableKey<S extends string, A extends string = never> = S extends `${infer H};${infer T}`
  ? TableKey<T, A | (H extends `${infer K}>${string}` ? K : never)>
  : A | (S extends `${infer K}>${string}` ? K : never)
type Spec = Readonly<Record<string, Check>>

export const isBool = (v: unknown): boolean => typeof v === 'boolean'
export const isStr = (v: unknown): boolean => typeof v === 'string'
export const isNullOrStr = (v: unknown): boolean => v === null || typeof v === 'string'
export const isStrArray: Check = (v) => G.denseEvery(v, isStr)
const anyKey = () => true
const words = (s: string) => s.split(' ')
const w = (s: string): Check => V.isOneOf(words(s))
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
function arr(c: Check): Check {
  return (v, s, st) =>
    G.denseEvery(v, (it, i) =>
      c(it, s, Array.isArray(st) && Object.hasOwn(st, i) ? st[i] : undefined)
    )
}
const isSafeObj: Check = (v) => V.isActualPlainObject(v) && G.noReservedDeep(v)
const entriesOk = (
  v: unknown,
  s: boolean,
  stored: unknown,
  get: (k: string) => Check | undefined
) => {
  const st = V.isActualPlainObject(stored) ? stored : undefined
  return (
    V.isActualPlainObject(v) &&
    Object.entries(v).every(([k, val]) => {
      const c = V.isReservedPrototypeKey(k) ? null : get(k)
      return (
        c !== null &&
        (c
          ? c(val, s, st && Object.hasOwn(st, k) ? st[k] : undefined)
          : s
            ? G.isOpaqueEcho(val, st, k)
            : G.noReservedDeep(val))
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
    entriesOk(v, strict, st, (k) => (Object.hasOwn(s, k) ? s[k] : undefined)) &&
    V.isActualPlainObject(v) &&
    Object.entries(s).every(([k, c]) => Object.hasOwn(v, k) || c(undefined, strict))
}
const plainStrMap = rec(anyKey, isStr)
const isPluginId = (v: unknown): boolean =>
  typeof v === 'string' &&
  /^plugin:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/.test(v)
const isHostId = (v: unknown): boolean => typeof v === 'string' && parseExecutionHostId(v) !== null
const isSrcId = (v: unknown): boolean =>
  typeof v === 'string' && v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_-]+$/.test(v)
const isOrderedProvider = V.isOneOf(ORDERED_ACCOUNT_PROVIDERS)

const ATOMS: Record<string, Check> = {
  '*': anyKey,
  s: isStr,
  b: isBool,
  n: isFiniteNumber,
  i: (v) => typeof v === 'number' && Number.isInteger(v),
  m: (v) => isFiniteNumber(v) && v >= 0,
  ns: isNullOrStr,
  sa: isStrArray,
  sm: plainStrMap,
  nm: rec(anyKey, isFiniteNumber),
  tc: rec(V.isOneOf(TERMINAL_COLOR_KEYS), opt(isStr)),
  hi: isHostId,
  pi: isPluginId,
  so: isSafeObj,
  t: isTuiAgent,
  t1: lit(true),
  p: V.isOneOf(AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS),
  op: isOrderedProvider,
  sid: isStructuredAgentId,
  ht: isAgentHookTarget,
  pg: isProjectGroupingMode,
  ap: isAgentPermissionChoice,
  ag: isAndroidGpuMode,
  ev: V.isOneOf(EXTERNAL_WORKTREE_VISIBILITIES),
  bs: V.isOneOf(BUILT_IN_WORKTREE_VISIBILITY_SOURCES.map((s) => s.id)),
  sr: isSrcId,
  ne: (v) => typeof v === 'string' && v.length > 0,
  at: nil((v) => v === 'match-terminal' || isPluginId(v)),
  et: nil((v) => v === 'light' || v === 'dark' || isPluginId(v)),
  dfe: V.isOneOf(GIT_DIFF_ENCODINGS),
  aum: V.isOneOf(AUTOMATIC_UPDATE_MODES),
  ava: V.isOneOf(AVATAR_IMAGE_AGENTS),
  phb: V.isOneOf(HIDEABLE_PANE_HEADER_BUTTONS),
  cxa: V.isCodexManagedAccount,
  cla: V.isClaudeManagedAccount
}
const parseAtom = (tok: string): Check =>
  tok.endsWith('?')
    ? opt(parseAtom(tok.slice(0, -1)))
    : tok.includes('=>')
      ? ((p) => rec((key) => ATOMS[p[0]](key, false), parseAtom(p[1])))(tok.split('=>'))
      : tok.startsWith('~')
        ? nil(parseAtom(tok.slice(1)))
        : tok.endsWith('[]')
          ? arr(parseAtom(tok.slice(0, -2)))
          : tok.startsWith('=')
            ? lit(tok.slice(1))
            : tok.includes('|')
              ? V.isOneOf(tok.split('|'))
              : ATOMS[tok]
const spec = (desc: string, extra?: Spec): Check =>
  obj({
    ...extra,
    ...Object.fromEntries(
      (desc ? words(desc) : []).map((p) => [p.split(':')[0], parseAtom(p.split(':')[1])])
    )
  })
export function keyMap<const S extends string>(
  s: SplitW<S> extends keyof GlobalSettings ? S : never,
  c: Check
): Record<SplitW<S>, Check> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SplitW<S> matches s.split(' ') and is constrained to keyof GlobalSettings.
  return Object.fromEntries(words(s).map((k) => [k, c])) as Record<SplitW<S>, Check>
}
export const keySet = <const S extends string>(
  s: SplitW<S> extends keyof GlobalSettings ? S : never
): ReadonlySet<string> => new Set(words(s))
const checkTable = <const S extends string>(
  s: TableKey<S> extends keyof GlobalSettings ? S : never
): Record<TableKey<S>, Check> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each entry parses `key>rule` constrained to keyof GlobalSettings.
  Object.fromEntries(
    s.split(';').map((p) => {
      const i = p.indexOf('>')
      const d = p.slice(i + 1)
      return [
        p.slice(0, i),
        d.startsWith('[') ? arr(spec(d.slice(1, -1))) : d.includes(':') ? spec(d) : parseAtom(d)
      ]
    })
  ) as Record<TableKey<S>, Check>

const mapShape = (names: readonly string[], slot: V.OpaqueShape | true): V.OpaqueShape =>
  Object.fromEntries(names.map((k) => [k, slot]))
const sw = (s: string) => mapShape(words(s), true)
const AGENT_STR = mapShape(ALL_TUI_AGENTS, true)
const MODEL_SEL: V.OpaqueShape = {
  selectedModelByAgent: AGENT_STR,
  selectedModelByAgentByHost: { '*': AGENT_STR },
  selectedThinkingByModel: { '*': true }
}
const AGENT_MODELS = mapShape(ALL_TUI_AGENTS, {
  '[]': {
    ...sw('id label defaultThinkingLevel isDefault'),
    thinkingLevels: { '[]': sw('id label') }
  }
})
const AI_COMMON: V.OpaqueShape = {
  ...sw('enabled agentId customAgentCommand'),
  ...MODEL_SEL,
  discoveredModelsByAgent: AGENT_MODELS,
  discoveredModelsByAgentByHost: { '*': AGENT_MODELS }
}
const SOURCE_AI: V.OpaqueShape = {
  ...AI_COMMON,
  actions: V.ACTION_MAP_SHAPE,
  launchActionDefaults: V.ACTION_MAP_SHAPE,
  discoveredAtByAgentByHost: { '*': AGENT_STR },
  instructionsByOperation: mapShape(AI_TEXT_ACTION_IDS, true),
  modelOverridesByOperation: mapShape(AI_TEXT_ACTION_IDS, MODEL_SEL),
  prCreationDefaults: sw('draft useTemplate generateDetailsOnOpen openAfterCreate')
}
function hasOnlyKnownKeys(v: unknown, sh: V.OpaqueShape): boolean {
  if (Array.isArray(v)) {
    const it = sh['[]']
    return it === true
      ? G.denseEvery(v, G.noReservedDeep)
      : it !== undefined && G.denseEvery(v, (e) => hasOnlyKnownKeys(e, it))
  }
  return (
    !V.isActualPlainObject(v) ||
    Object.entries(v).every(([k, e]) => {
      const s = V.isReservedPrototypeKey(k) ? undefined : Object.hasOwn(sh, k) ? sh[k] : sh['*']
      return s === true || (s !== undefined && hasOnlyKnownKeys(e, s))
    })
  )
}
const stripUndef = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stripUndef)
    : V.isActualPlainObject(v)
      ? Object.fromEntries(
          Object.entries(v).flatMap(([k, e]) => (e === undefined ? [] : [[k, stripUndef(e)]]))
        )
      : v
const isStrictAi = <T>(v: unknown, salvage: V.Salvager<T>, shape: V.OpaqueShape, extra: string) =>
  V.isActualPlainObject(v) &&
  hasOnlyKnownKeys(v, shape) &&
  words(
    `enabled agentId selectedModelByAgent selectedThinkingByModel customAgentCommand ${extra}`
  ).every((k) => Object.hasOwn(v, k) && v[k] !== undefined) &&
  salvage(stripUndef(v))?.repaired === false

const isLoadedAgents =
  (
    schema: {
      shape: Record<string, unknown>
      safeParse: (v: unknown) => { success: boolean; data?: { id: string } }
    },
    limit: number
  ): Check =>
  (v) => {
    const seen = new Set<string>()
    return (
      Array.isArray(v) &&
      v.length <= limit &&
      G.denseEvery(v, (item) => {
        const p = G.noReservedDeep(item)
          ? schema.safeParse(G.splitKnownKeys(item, schema.shape)?.known)
          : null
        return Boolean(p?.success && p.data && !seen.has(p.data.id) && seen.add(p.data.id))
      })
    )
  }

const isDays = rng(WC.WORKSPACE_CLEANUP_POLICY_MIN_DAYS, WC.WORKSPACE_CLEANUP_POLICY_MAX_DAYS, true)
Object.assign(ATOMS, {
  en: spec('enabled:b'),
  pr: nil(spec('name:s address:s')),
  rs: spec('host:ns wsl:*=>ns', { hostPick: opt(spec('id:ns by:person|automatic keep:t1?')) }),
  sb: rec(anyKey, rec(anyKey, or(isStr, isBool))),
  so2: spec('model:s? valuesByModel:sb?'),
  glp: spec('host:s path:s'),
  glr: spec('host:s path:s lastOpenedAt:s'),
  ghr: spec('owner:s ownerType:organization|user number:i host:s?'),
  ghrc: spec('owner:s ownerType:organization|user number:i host:s? lastOpenedAt:s'),
  ghv: spec('viewId:s'),
  wcs: spec('id:sr rootPath:ne'),
  wsp: spec('builtIn:bs=>ev? custom:sr=>ev?'),
  hso: spec('displayLabel:s? terminalRemotePredictiveEcho:auto|always|off?'),
  ncso: spec('model:s? valuesByModel:sb? interactive:so2? interactiveByAccount:*=>so2?'),
  alc: spec('model:s? options:sm?'),
  wah: spec('distro:s previousWslDistro:ns'),
  p100: rng(0, 100),
  vd: nil(rng(1, VAULT_MAX, true))
})
const cmdSpec = (x: string, e?: Spec) =>
  spec(`id:s label:s ${x}`, {
    scope: opt(or(spec('type:=global'), spec('type:=repo repoId:s'))),
    ...e
  })
const isAgentCmd = cmdSpec('action:=agent-prompt prompt:s', { agent: isTuiAgent })
const isShellCmd = cmdSpec('action:=terminal-command? command:s appendEnter:b')
const SIDEBAR_DESC =
  'workspaces:b? showProjectsSection:b? plainTerminals:b? closedThreads:b? reviews:b? workspaceName:b? projectName:b? agentIcon:b? timestamp:b? status:b? newChatsStartIn:last|new?'

export const SHARED_RPC_CHECKS: Partial<Record<keyof GlobalSettings, Check>> = {
  ...checkTable(
    'newTabMenuLayout>order:sa hidden:sa;floatingTerminalNewTabMenuLayout>order:sa hidden:sa;disabledTuiAgents>t[];agentDefaultArgs>t=>s;agentDefaultEnv>t=>sm;prBotAuthorOverrides>sa;automaticAccountSwitchingByProvider>p=>b;worktreeVisibilityDefaults>external:ev? customSources:wcs[]? sourcePreferences:wsp?;githubProjects>pinned:ghr[] recent:ghrc[] lastViewByProject:*=>ghv activeProject:~ghr'
  ),
  workspaceCleanupPolicy: spec(
    'botWorkspaces:en? merged:en automationRuns:en orchestrationWorkers:en',
    {
      unchanged: spec('enabled:b', { afterDays: isDays }),
      inactive: spec('enabled:b', {
        afterDays: isDays,
        action: V.isOneOf(WC.WORKSPACE_CLEANUP_INACTIVE_ACTIONS)
      }),
      keepWhen: V.isOneOf(WC.WORKSPACE_CLEANUP_KEEP_WHEN_VALUES)
    }
  ),
  nativeChatPromptSuggestionPredictor: or(
    spec('mode:=auto'),
    spec('mode:=agent', {
      agentId: isTuiAgent,
      model: opt((v) => typeof v === 'string' && v.length >= 1 && v.length <= 160)
    })
  )
}
export const READ_ONLY_SHARED_CHECKS: Partial<Record<keyof GlobalSettings, Check>> = {
  providerAccountOrder: rec(isOrderedProvider, isStrArray),
  customAcpAgents: isLoadedAgents(Acp.customAcpAgentConfigSchema, Acp.CUSTOM_ACP_AGENT_LIMIT),
  customCliAgents: isLoadedAgents(Cli.customCliAgentConfigSchema, Cli.MAX_CUSTOM_CLI_AGENTS)
}

/** Non-primitive main-owned protected keys ignored on desktop settings:set, validated on load. */
export const PROTECTED_CUSTOM_LOAD_CHECKS = {
  ...checkTable(
    'pluginConsents>sm;pluginExternalHostGrants>*=>sa;telemetry>so;activeRuntimeEnvironmentId>ns;settingsFileState>governed:sa pending:*=>so paused:t1?;accountCooldowns>p=>nm;accountFallbackCooldowns>p=>nm;automaticAccountSwitchHandledCuts>p=>sa;automaticAccountSwitchFloors>p=>n;automaticAccountSwitchHistory>p=>so'
  ),
  antigravityChatAuth: (v) =>
    isSafeObj(v, false) && AntigravityChatAuthConfigSchema.safeParse(v).success,
  agentHookAdmission: or(
    (v) => parseAgentHookAdmission(v) !== undefined,
    spec('state:candidate|new', { version: lit(1) }),
    spec('state:=new', { version: lit(2) })
  ),
  agentCliAutoUpdateDefault: or(lit('on'), spec('installedVersion:s startsAt:n'))
} as const satisfies Partial<Record<keyof GlobalSettings, Check>>

export const DESKTOP_CUSTOM_CHECKS = {
  ...checkTable(
    'experimentalSharedCodexServersUserSet>t1;leftSidebarAppearanceMode>default|match-terminal|tinted;terminalFontWeightWindowsRegular>notice-pending|done;terminalGpuAcceleration>auto|on|off;claudeCodeThemeSyncOffer>pending|settled;localAccountRuntime>auto|host|wsl;localAgentRuntime>host|wsl;terminalWindowsPowerShellImplementation>auto|powershell.exe|pwsh.exe;claudeAgentTeamsMode>off|in-process|native-panes-shim;browserProfileScope>shared|repo|worktree;floatingTerminalTriggerLocation>floating-button|status-bar;terminalMacOptionAsAlt>auto|true|false|left|right;mobilePairingConnectionMode>automatic|local-only;experimentalAgentDashboardMode>in-window|popout;terminalRemotePredictiveEcho>auto|always|off;terminalRemotePredictiveEchoStyle>underline|dim|none;agentCliUpdateMode>off|remind|auto;mobileEmulatorOpeningMode>last-used|ask|specific;nativeChatSendShortcut>enter|mod-enter|shift-enter;nativeChatEscapeToStop>stop|confirm|ignore;claudeAccountSwitchRunningSessions>ask|restart|keep;antigravityAccountSwitchRunningSessions>ask|restart|keep;openLinksInAppPlacement>split|tab;pluginUpdatePolicy>auto|manual;windowMaterial>off|translucent|blur;editorKeybindings>default|vim;tabSwitchKeybindingSeed>pending|done|legacy;searchKeybindingSeed>pending|done|legacy;nonMacSearchKeybindingSeed>pending|done|legacy;agentHookPrompt>never|all;unifiedSidebarIntro>preview|dismissed;computerAwakeMode>on|off|auto;mobileAutoRestoreFitMs>~m;agentHibernationIdleMs>m;generatedAvatarDescriptions>sm;themeBeforePlugin>~system|dark|light;defaultWorktreeHostId>~hi;pluginAppTheme>~pi;pluginIconTheme>~pi;pluginAppThemeLight>at;pluginAppThemeDark>at;editorThemeLight>et;editorThemeDark>et;terminalColorOverrides>tc;terminalColorOverridesLight>tc;mobilePairingInterface>pr;runtimePairingInterface>pr;activeCodexManagedAccountIdsByRuntime>rs;activeClaudeManagedAccountIdsByRuntime>rs;terminalQuickCommandsUnavailable>so[];nativeChatProviders>sid=>b;browserDefaultProfileIdByHostId>hi=>s;agentCmdOverrides>t=>s;keybindings>*=>sa;hostSettingOverrides>hi=>hso;nativeChatSessionOptions>*=>ncso;agentLaunchChoices>t=>alc;gitlabProjects>pinned:glp[] recent:glr[];aiVaultSearch>enabled:b historyDays:vd;wslDriveRuntimeAsk>notNowUntil:n? answeredProjectIds:sa? globalDefaultDeclined:b? accountHold:wah?;notifications>enabled:b? agentTaskComplete:b? agentNeedsInput:b? terminalBell:b? suppressWhenFocused:b? notifyHiddenWorkspaces:b? dockUnreadBadge:b? customSoundId:system|none|two-tone|bong|thump|blip|sonar|blop|ding|clack|beep|custom? customSoundPath:ns? customSoundVolume:p100? mutedNotificationSourceIds:hi[]?;diffFileEncoding>dfe;automaticUpdateMode>aum;projectGroupingMode>pg;projectGroupingOverrides>*=>pg;mobileEmulatorAndroidGpu>ag;agentPermissionDefault>ap;agentPermissionOverrides>t=>ap;avatarGenerationAgent>ava;agentHookConsent>ht=>granted|declined;codexManagedAccounts>cxa[];claudeManagedAccounts>cla[];paneHeaderHiddenButtons>phb[];mobileEmulatorRecentDevices>[id:s name:s lastUsedAt:s backend:ios|android kind:avd|device];terminalPluginPalettes>[id:pi colors:tc];workspaceDirHistory>[path:s nestWorkspaces:b];terminalCustomThemes>[id:s name:s importedAt:s source:warp|ghostty|manual mode:dark|light|unknown terminal:tc sourceLabel:s? unsupportedFeatures:sa?];openInApplications>[id:s label:s command:s];codexSessionSourceHome>host:s? wsl:sm?;threadRowDisplay>projectBadge:b? workspaceName:b? projectName:b? agentIcon:b? timestamp:b? status:b?;bunAotRolloutEnrolledChannels>next:b? stable:b?'
  ),
  leftSidebarTintColor: (v) => typeof v === 'string' && HEX_COLOR_RE.test(v.trim()),
  leftSidebarTintOpacity: rng(0, 1),
  appIcon: V.isOneOf([...APP_ICON_OPTIONS.map((o) => o.id), CUSTOM_APP_ICON_ID]),
  localWindowsRuntimeDefault: or(spec('kind:=windows-host'), spec('kind:=wsl distro:ns')),
  promptCacheTtlMs: or(lit(300_000), lit(3_600_000)),
  updateDelayDays: rng(0, 90, true),
  browserMemorySaverHours: rng(BM_MIN, BM_MAX),
  unifiedSidebarView: (v, s, st) =>
    spec(
      `${SIDEBAR_DESC} threadGroupBy:none|repo|pr-status|agent-status${!s ? '|workspace-status' : ''}?`
    )(v, s, st),
  sidebarSectionsIntro: or(
    w('new ready dismissed preview restore restore-without-bots'),
    spec('version:s'),
    obj({ undo: spec('showProjectsSection:b? showBotsSection:b? showThreadsSection:b?') })
  ),
  uiLanguageBeforePlugin: nil((v) => typeof v === 'string' && normalizeUiLanguage(v) === v),
  managedAccountDisplayNames: rec(isOrderedProvider, opt(plainStrMap)),
  terminalQuickCommands: arr(
    (v, s, st) =>
      V.isActualPlainObject(v) && (v.action === 'agent-prompt' ? isAgentCmd : isShellCmd)(v, s, st)
  ),
  nativeChatAppearance: spec(
    'fontFamily:s? width:comfortable|wide|full? matchTerminalInterface:b?',
    {
      fontSize: opt(rng(NCA.MIN_NATIVE_CHAT_FONT_SIZE, NCA.MAX_NATIVE_CHAT_FONT_SIZE)),
      codeFontSize: opt(
        rng(NCA.MIN_NATIVE_CHAT_CODE_FONT_SIZE, NCA.MAX_NATIVE_CHAT_CODE_FONT_SIZE)
      ),
      lineHeight: opt(rng(NCA.MIN_NATIVE_CHAT_LINE_HEIGHT, NCA.MAX_NATIVE_CHAT_LINE_HEIGHT)),
      contrast: opt(rng(50, 150))
    }
  ),
  commitMessageAi: (v) =>
    isStrictAi(
      v,
      V.salvageCommitMessageAiFields,
      { ...AI_COMMON, customPrompt: true },
      'customPrompt'
    ),
  sourceControlAi: (v) =>
    isStrictAi(v, V.salvageSourceControlAiFields, SOURCE_AI, 'instructionsByOperation'),
  voice: obj({ ...V.VOICE_FIELD_CHECKS, dictationTerms: opt(arr(obj(V.DICTATION_TERM_SPEC))) })
} as const satisfies Partial<Record<keyof GlobalSettings, Check>>
