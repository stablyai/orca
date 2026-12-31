import type { GlobalSettings } from './global-settings-types'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from './host-owned-settings'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import { ALL_TUI_AGENTS } from '../agent-launch/catalog/tui-agent-display-names'
import { isStructuredAgentId } from '../agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isAgentPermissionChoice } from '../agent-launch/permissions/tui-agent-permission-choice'
import { isAgentHookTarget } from '../agent-hook-listener/configuration/agent-hook-types'
import { parseAgentHookAdmission } from '../agent-hook-listener/configuration/agent-hook-consent'
import { AntigravityChatAuthConfigSchema } from '../agent-accounts/antigravity/antigravity-chat-auth-config'
import { AI_VAULT_SEARCH_HISTORY_DAYS_MAX } from '../ai-vault/search/ai-vault-search-history-days'
import { APP_ICON_OPTIONS, CUSTOM_APP_ICON_ID } from '../app-lifecycle/identity/app-icon'
import { AVATAR_IMAGE_AGENTS } from '../avatar-generation/avatar-generation-contract'
import * as BrowserMem from '../browser/guest-lifecycle/browser-memory-saver'
import { HEX_COLOR_RE } from '../color/color-validation'
import { isAndroidGpuMode } from '../emulator/emulator-boot-settings'
import { parseExecutionHostId } from '../execution-host/execution-host'
import { GIT_DIFF_ENCODINGS } from '../git/diff/git-diff-encoding'
import { normalizeUiLanguage } from '../i18n/ui-language'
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

export type Check = (value: unknown, strict: boolean) => boolean

const words = (s: string): string[] => s.split(' ')
const oneOfWords = (s: string) => V.isOneOf(words(s))
function numRange(min: number, max: number, int = false): Check {
  return (v) => isFiniteNumber(v) && (!int || Number.isInteger(v)) && v >= min && v <= max
}
export const isStrArray: Check = (v) => Array.isArray(v) && v.every(V.isStr)
function opt(c: Check): Check {
  return (v, s) => v === undefined || c(v, s)
}
function nullOr(c: Check): Check {
  return (v, s) => v === null || c(v, s)
}
export function arrOf(c: Check): Check {
  return (v, s) => Array.isArray(v) && v.every((i) => c(i, s))
}
const noOwnReserved = (v: unknown): boolean =>
  !V.isActualPlainObject(v) || Object.keys(v).every((k) => !V.isReservedPrototypeKey(k))
export function recordOf(keyCheck: (k: string) => boolean, valCheck: Check): Check {
  return (v, strict) =>
    V.isActualPlainObject(v) &&
    Object.entries(v).every(([k, val]) =>
      V.isReservedPrototypeKey(k)
        ? false
        : keyCheck(k)
          ? valCheck(val, strict)
          : !strict && noOwnReserved(val)
    )
}
function objectOf(spec: Readonly<Record<string, Check>>): Check {
  return (v, strict) =>
    V.isActualPlainObject(v) &&
    Object.entries(v).every(([k, val]) =>
      V.isReservedPrototypeKey(k)
        ? false
        : Object.hasOwn(spec, k)
          ? spec[k](val, strict)
          : !strict && noOwnReserved(val)
    ) &&
    Object.entries(spec).every(([k, c]) => Object.hasOwn(v, k) || c(undefined, strict))
}
const fieldSpec = (names: string, check: Check): Record<string, Check> =>
  Object.fromEntries(words(names).map((k) => [k, check]))
const optBoolObj = (names: string) => objectOf(fieldSpec(names, opt(V.isBool)))
export const plainStrMap = recordOf(V.anyKey, V.isStr)

const mapShape = (names: readonly string[], slot: V.OpaqueShape | true): V.OpaqueShape =>
  Object.fromEntries(names.map((k) => [k, slot]))
const shapeWords = (s: string): V.OpaqueShape => mapShape(words(s), true)
const AGENT_STR_SHAPE = mapShape(ALL_TUI_AGENTS, true)
const HOST_AGENT_SHAPE: V.OpaqueShape = { '*': AGENT_STR_SHAPE }
const MODEL_CAP_SHAPE: V.OpaqueShape = {
  '[]': {
    ...shapeWords('id label defaultThinkingLevel isDefault'),
    thinkingLevels: { '[]': shapeWords('id label') }
  }
}
const AGENT_MODELS_SHAPE = mapShape(ALL_TUI_AGENTS, MODEL_CAP_SHAPE)
const AI_COMMON_SHAPE: V.OpaqueShape = {
  ...shapeWords('enabled agentId customAgentCommand'),
  selectedModelByAgent: AGENT_STR_SHAPE,
  selectedModelByAgentByHost: HOST_AGENT_SHAPE,
  discoveredModelsByAgent: AGENT_MODELS_SHAPE,
  discoveredModelsByAgentByHost: { '*': AGENT_MODELS_SHAPE },
  selectedThinkingByModel: { '*': true }
}
const COMMIT_AI_SHAPE: V.OpaqueShape = { ...AI_COMMON_SHAPE, customPrompt: true }
const SOURCE_AI_SHAPE: V.OpaqueShape = {
  ...AI_COMMON_SHAPE,
  actions: V.ACTION_MAP_SHAPE,
  launchActionDefaults: V.ACTION_MAP_SHAPE,
  discoveredAtByAgentByHost: HOST_AGENT_SHAPE,
  instructionsByOperation: mapShape(AI_TEXT_ACTION_IDS, true),
  modelOverridesByOperation: mapShape(AI_TEXT_ACTION_IDS, {
    selectedModelByAgent: AGENT_STR_SHAPE,
    selectedModelByAgentByHost: HOST_AGENT_SHAPE,
    selectedThinkingByModel: { '*': true }
  }),
  prCreationDefaults: shapeWords('draft useTemplate generateDetailsOnOpen openAfterCreate')
}
function hasOnlyKnownKeys(value: unknown, shape: V.OpaqueShape): boolean {
  if (Array.isArray(value)) {
    const item = shape['[]']
    return item === true || (item !== undefined && value.every((e) => hasOnlyKnownKeys(e, item)))
  }
  return (
    !V.isActualPlainObject(value) ||
    Object.entries(value).every(([key, entry]) => {
      if (V.isReservedPrototypeKey(key)) {
        return false
      }
      const slot = Object.hasOwn(shape, key) ? shape[key] : shape['*']
      return slot === true || (slot !== undefined && hasOnlyKnownKeys(entry, slot))
    })
  )
}
const stripUndefined = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stripUndefined)
    : V.isActualPlainObject(v)
      ? Object.fromEntries(
          Object.entries(v).flatMap(([k, entry]) =>
            entry === undefined ? [] : [[k, stripUndefined(entry)]]
          )
        )
      : v
const AI_REQUIRED =
  'enabled agentId selectedModelByAgent selectedThinkingByModel customAgentCommand'
function isStrictAi<T>(v: unknown, salvage: V.Salvager<T>, shape: V.OpaqueShape, extra: string) {
  if (
    !V.isActualPlainObject(v) ||
    !hasOnlyKnownKeys(v, shape) ||
    !words(`${AI_REQUIRED} ${extra}`).every((k) => Object.hasOwn(v, k) && v[k] !== undefined)
  ) {
    return false
  }
  const res = salvage(stripUndefined(v))
  return res !== null && !res.repaired
}

const PLUGIN_CONTENT_ID_RE =
  /^plugin:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/
const isPluginContentId: V.ValueCheck = (v) => typeof v === 'string' && PLUGIN_CONTENT_ID_RE.test(v)
const isExecutionHostId: V.ValueCheck = (v) =>
  typeof v === 'string' && parseExecutionHostId(v) !== null
const isHexColorStr: V.ValueCheck = (v) => typeof v === 'string' && HEX_COLOR_RE.test(v.trim())
const isTerminalColorOverrides = recordOf(V.isOneOf(TERMINAL_COLOR_KEYS), opt(V.isStr))
const isExternalVisibility = V.isOneOf(EXTERNAL_WORKTREE_VISIBILITIES)
const isSourceId: V.ValueCheck = (v) =>
  typeof v === 'string' && v.length > 0 && v.length <= 128 && /^[A-Za-z0-9_-]+$/.test(v)
const isSeed = oneOfWords('pending done legacy')
const isRunningSessions = oneOfWords('ask restart keep')
const isPredictiveEcho = oneOfWords('auto always off')
const isStrMap = (names: string) => objectOf(fieldSpec(names, V.isStr))
const isPairingInterface = nullOr(isStrMap('name address'))
const isAppThemeSlot = nullOr((v) => v === 'match-terminal' || isPluginContentId(v))
const isEditorTheme = nullOr((v) => v === 'light' || v === 'dark' || isPluginContentId(v))
const isProviderKey = V.isOneOf(AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)
const isCooldownMap = recordOf(isProviderKey, recordOf(V.anyKey, isFiniteNumber))
export const isNewTabMenuLayout = objectOf({ order: isStrArray, hidden: isStrArray })
const isBuiltInSourceId = V.isOneOf(BUILT_IN_WORKTREE_VISIBILITY_SOURCES.map((s) => s.id))
export const isWorktreeVisibilityDefaults = objectOf({
  external: opt(isExternalVisibility),
  customSources: opt(arrOf(objectOf({ id: isSourceId, rootPath: V.isNonEmptyStr }))),
  sourcePreferences: opt(
    objectOf({
      builtIn: opt(recordOf(isBuiltInSourceId, isExternalVisibility)),
      custom: opt(recordOf(isSourceId, isExternalVisibility))
    })
  )
})
const GH_REF_SPEC = {
  owner: V.isStr,
  ownerType: oneOfWords('organization user'),
  number: (v: unknown) => typeof v === 'number' && Number.isInteger(v),
  host: opt(V.isStr)
} as const
const isGhRef = objectOf(GH_REF_SPEC)
export const isGitHubProjectSettings = objectOf({
  pinned: arrOf(isGhRef),
  recent: arrOf(objectOf({ ...GH_REF_SPEC, lastOpenedAt: V.isStr })),
  lastViewByProject: recordOf(V.anyKey, objectOf({ viewId: V.isStr })),
  activeProject: nullOr(isGhRef)
})
const isEnabledObj = objectOf({ enabled: V.isBool })
const isDays = numRange(
  WC.WORKSPACE_CLEANUP_POLICY_MIN_DAYS,
  WC.WORKSPACE_CLEANUP_POLICY_MAX_DAYS,
  true
)
export const isWorkspaceCleanupPolicy = objectOf({
  botWorkspaces: opt(isEnabledObj),
  merged: isEnabledObj,
  unchanged: objectOf({ enabled: V.isBool, afterDays: isDays }),
  inactive: objectOf({
    enabled: V.isBool,
    afterDays: isDays,
    action: V.isOneOf(WC.WORKSPACE_CLEANUP_INACTIVE_ACTIONS)
  }),
  automationRuns: isEnabledObj,
  orchestrationWorkers: isEnabledObj,
  keepWhen: V.isOneOf(WC.WORKSPACE_CLEANUP_KEEP_WHEN_VALUES)
})
export const isPromptSuggestionPredictor: Check = (v, s) =>
  objectOf({ mode: (x) => x === 'auto' })(v, s) ||
  objectOf({
    mode: (x) => x === 'agent',
    agentId: isTuiAgent,
    model: opt((x) => typeof x === 'string' && x.length >= 1 && x.length <= 160)
  })(v, s)
const isManagedAccountRuntimeSelection = objectOf({
  host: V.isNullOrStr,
  wsl: recordOf(V.anyKey, V.isNullOrStr),
  hostPick: opt(
    objectOf({
      id: V.isNullOrStr,
      by: oneOfWords('person automatic'),
      keep: opt((v) => v === true)
    })
  )
})
const isPartialNotifications = objectOf({
  ...fieldSpec(
    'enabled agentTaskComplete agentNeedsInput terminalBell suppressWhenFocused notifyHiddenWorkspaces dockUnreadBadge',
    opt(V.isBool)
  ),
  customSoundId: opt(
    oneOfWords('system none two-tone bong thump blip sonar blop ding clack beep custom')
  ),
  customSoundPath: opt(V.isNullOrStr),
  customSoundVolume: opt(numRange(0, 100)),
  mutedNotificationSourceIds: opt(arrOf(isExecutionHostId))
})
const isStrOrBool: Check = (v) => typeof v === 'string' || typeof v === 'boolean'
const SAVED_OPTS = {
  model: opt(V.isStr),
  valuesByModel: opt(recordOf(V.anyKey, recordOf(V.anyKey, isStrOrBool)))
} as const
const isSavedOpts = objectOf(SAVED_OPTS)
const isPersistedNativeChatSessionOptions = recordOf(
  V.anyKey,
  objectOf({
    ...SAVED_OPTS,
    interactive: opt(isSavedOpts),
    interactiveByAccount: opt(recordOf(V.anyKey, isSavedOpts))
  })
)
const isQuickCmdScope: Check = (v, s) =>
  objectOf({ type: (x) => x === 'global' })(v, s) ||
  objectOf({ type: (x) => x === 'repo', repoId: V.isStr })(v, s)
const QUICK_BASE = { id: V.isStr, label: V.isStr, scope: opt(isQuickCmdScope) } as const
const isAgentCmd = objectOf({
  ...QUICK_BASE,
  action: (x) => x === 'agent-prompt',
  agent: isTuiAgent,
  prompt: V.isStr
})
const isShellCmd = objectOf({
  ...QUICK_BASE,
  action: opt((x) => x === 'terminal-command'),
  command: V.isStr,
  appendEnter: V.isBool
})
const isTerminalQuickCommand: Check = (v, s) =>
  V.isActualPlainObject(v) && (v.action === 'agent-prompt' ? isAgentCmd : isShellCmd)(v, s)
const SIDEBAR_BOOLS = fieldSpec(
  'workspaces showProjectsSection plainTerminals closedThreads reviews workspaceName projectName agentIcon timestamp status',
  opt(V.isBool)
)
const GROUP_BASE = 'none repo pr-status agent-status'
const isUnifiedSidebarView = (legacy: boolean) =>
  objectOf({
    ...SIDEBAR_BOOLS,
    threadGroupBy: opt(oneOfWords(legacy ? `${GROUP_BASE} workspace-status` : GROUP_BASE)),
    newChatsStartIn: opt(oneOfWords('last new'))
  })

/** Non-primitive main-owned protected keys ignored on desktop settings:set, validated on load. */
export const PROTECTED_CUSTOM_LOAD_CHECKS = {
  antigravityChatAuth: (v) =>
    V.isActualPlainObject(v) && AntigravityChatAuthConfigSchema.safeParse(v).success,
  pluginConsents: plainStrMap,
  pluginExternalHostGrants: recordOf(V.anyKey, isStrArray),
  agentHookAdmission: (v, strict) =>
    parseAgentHookAdmission(v) !== undefined ||
    objectOf({ version: (x) => x === 1, state: oneOfWords('candidate new') })(v, strict) ||
    objectOf({ version: (x) => x === 2, state: (x) => x === 'new' })(v, strict),
  settingsFileState: objectOf({
    governed: isStrArray,
    pending: recordOf(V.anyKey, V.isActualPlainObject),
    paused: opt((v) => v === true)
  }),
  agentCliAutoUpdateDefault: (v, strict) =>
    v === 'on' || objectOf({ installedVersion: V.isStr, startsAt: isFiniteNumber })(v, strict),
  telemetry: V.isActualPlainObject,
  activeRuntimeEnvironmentId: V.isNullOrStr,
  accountCooldowns: isCooldownMap,
  accountFallbackCooldowns: isCooldownMap,
  automaticAccountSwitchHandledCuts: recordOf(isProviderKey, isStrArray),
  automaticAccountSwitchFloors: recordOf(isProviderKey, isFiniteNumber),
  automaticAccountSwitchHistory: recordOf(isProviderKey, V.isActualPlainObject)
} as const satisfies Partial<Record<keyof GlobalSettings, Check>>

export const DESKTOP_CUSTOM_CHECKS = {
  experimentalSharedCodexServersUserSet: (v) => v === true,
  leftSidebarAppearanceMode: oneOfWords('default match-terminal tinted'),
  leftSidebarTintColor: isHexColorStr,
  leftSidebarTintOpacity: numRange(0, 1),
  appIcon: V.isOneOf([...APP_ICON_OPTIONS.map((o) => o.id), CUSTOM_APP_ICON_ID]),
  terminalFontWeightWindowsRegular: oneOfWords('notice-pending done'),
  terminalGpuAcceleration: oneOfWords('auto on off'),
  claudeCodeThemeSyncOffer: oneOfWords('pending settled'),
  localAccountRuntime: oneOfWords('auto host wsl'),
  localAgentRuntime: oneOfWords('host wsl'),
  localWindowsRuntimeDefault: (v, s) =>
    objectOf({ kind: (x) => x === 'windows-host' })(v, s) ||
    objectOf({ kind: (x) => x === 'wsl', distro: V.isNullOrStr })(v, s),
  terminalWindowsPowerShellImplementation: oneOfWords('auto powershell.exe pwsh.exe'),
  claudeAgentTeamsMode: oneOfWords('off in-process native-panes-shim'),
  browserProfileScope: oneOfWords('shared repo worktree'),
  floatingTerminalTriggerLocation: oneOfWords('floating-button status-bar'),
  diffFileEncoding: V.isOneOf(GIT_DIFF_ENCODINGS),
  promptCacheTtlMs: (v) => v === 300_000 || v === 3_600_000,
  terminalMacOptionAsAlt: oneOfWords('auto true false left right'),
  mobileAutoRestoreFitMs: V.isNullOr(V.isNonNegNum),
  mobilePairingConnectionMode: oneOfWords('automatic local-only'),
  experimentalAgentDashboardMode: oneOfWords('in-window popout'),
  agentHibernationIdleMs: V.isNonNegNum,
  updateDelayDays: numRange(0, 90, true),
  browserMemorySaverHours: numRange(
    BrowserMem.MIN_BROWSER_MEMORY_SAVER_HOURS,
    BrowserMem.MAX_BROWSER_MEMORY_SAVER_HOURS
  ),
  terminalRemotePredictiveEcho: isPredictiveEcho,
  terminalRemotePredictiveEchoStyle: oneOfWords('underline dim none'),
  automaticUpdateMode: V.isOneOf(AUTOMATIC_UPDATE_MODES),
  agentCliUpdateMode: oneOfWords('off remind auto'),
  projectGroupingMode: isProjectGroupingMode,
  projectGroupingOverrides: recordOf(V.anyKey, isProjectGroupingMode),
  mobileEmulatorOpeningMode: oneOfWords('last-used ask specific'),
  mobileEmulatorAndroidGpu: isAndroidGpuMode,
  mobileEmulatorRecentDevices: arrOf(
    objectOf({
      ...fieldSpec('id name lastUsedAt', V.isStr),
      backend: oneOfWords('ios android'),
      kind: oneOfWords('avd device')
    })
  ),
  nativeChatSendShortcut: oneOfWords('enter mod-enter shift-enter'),
  nativeChatEscapeToStop: oneOfWords('stop confirm ignore'),
  claudeAccountSwitchRunningSessions: isRunningSessions,
  antigravityAccountSwitchRunningSessions: isRunningSessions,
  agentPermissionDefault: isAgentPermissionChoice,
  agentPermissionOverrides: recordOf(isTuiAgent, isAgentPermissionChoice),
  openLinksInAppPlacement: oneOfWords('split tab'),
  pluginUpdatePolicy: oneOfWords('auto manual'),
  windowMaterial: oneOfWords('off translucent blur'),
  avatarGenerationAgent: V.isOneOf(AVATAR_IMAGE_AGENTS),
  generatedAvatarDescriptions: plainStrMap,
  editorKeybindings: oneOfWords('default vim'),
  tabSwitchKeybindingSeed: isSeed,
  searchKeybindingSeed: isSeed,
  nonMacSearchKeybindingSeed: isSeed,
  agentHookPrompt: oneOfWords('never all'),
  agentHookConsent: recordOf(isAgentHookTarget, oneOfWords('granted declined')),
  unifiedSidebarIntro: oneOfWords('preview dismissed'),
  unifiedSidebarView: (v, strict) => isUnifiedSidebarView(!strict)(v, strict),
  sidebarSectionsIntro: (v, s) =>
    oneOfWords('new ready dismissed preview restore restore-without-bots')(v) ||
    objectOf({ version: V.isStr })(v, s) ||
    objectOf({ undo: optBoolObj('showProjectsSection showBotsSection showThreadsSection') })(v, s),
  computerAwakeMode: oneOfWords('on off auto'),
  uiLanguageBeforePlugin: V.isNullOr((v) => typeof v === 'string' && normalizeUiLanguage(v) === v),
  themeBeforePlugin: V.isNullOr(oneOfWords('system dark light')),
  defaultWorktreeHostId: V.isNullOr(isExecutionHostId),
  pluginAppTheme: V.isNullOr(isPluginContentId),
  pluginAppThemeLight: isAppThemeSlot,
  pluginAppThemeDark: isAppThemeSlot,
  editorThemeLight: isEditorTheme,
  editorThemeDark: isEditorTheme,
  pluginIconTheme: V.isNullOr(isPluginContentId),
  terminalPluginPalettes: arrOf(
    objectOf({ id: isPluginContentId, colors: isTerminalColorOverrides })
  ),
  workspaceDirHistory: arrOf(objectOf({ path: V.isStr, nestWorkspaces: V.isBool })),
  hostSettingOverrides: recordOf(
    isExecutionHostId,
    objectOf({ displayLabel: opt(V.isStr), terminalRemotePredictiveEcho: opt(isPredictiveEcho) })
  ),
  terminalCustomThemes: arrOf(
    objectOf({
      ...fieldSpec('id name importedAt', V.isStr),
      source: oneOfWords('warp ghostty manual'),
      mode: oneOfWords('dark light unknown'),
      terminal: isTerminalColorOverrides,
      sourceLabel: opt(V.isStr),
      unsupportedFeatures: opt(isStrArray)
    })
  ),
  terminalColorOverrides: isTerminalColorOverrides,
  terminalColorOverridesLight: isTerminalColorOverrides,
  terminalQuickCommands: arrOf(isTerminalQuickCommand),
  terminalQuickCommandsUnavailable: arrOf(V.isActualPlainObject),
  nativeChatSessionOptions: isPersistedNativeChatSessionOptions,
  nativeChatAppearance: objectOf({
    ...fieldSpec('fontSize codeFontSize lineHeight contrast', opt(isFiniteNumber)),
    fontFamily: opt(V.isStr),
    width: opt(oneOfWords('comfortable wide full')),
    matchTerminalInterface: opt(V.isBool)
  }),
  nativeChatProviders: recordOf(isStructuredAgentId, V.isBool),
  openInApplications: arrOf(isStrMap('id label command')),
  browserDefaultProfileIdByHostId: recordOf(isExecutionHostId, V.isStr),
  notifications: isPartialNotifications,
  codexManagedAccounts: arrOf(V.isCodexManagedAccount),
  claudeManagedAccounts: arrOf(V.isClaudeManagedAccount),
  activeCodexManagedAccountIdsByRuntime: isManagedAccountRuntimeSelection,
  activeClaudeManagedAccountIdsByRuntime: isManagedAccountRuntimeSelection,
  agentCmdOverrides: recordOf(isTuiAgent, V.isStr),
  codexSessionSourceHome: objectOf({ host: opt(V.isStr), wsl: opt(plainStrMap) }),
  agentLaunchChoices: recordOf(
    isTuiAgent,
    objectOf({ model: opt(V.isStr), options: opt(plainStrMap) })
  ),
  threadRowDisplay: optBoolObj('projectBadge workspaceName projectName agentIcon timestamp status'),
  commitMessageAi: (v) =>
    isStrictAi(v, V.salvageCommitMessageAiFields, COMMIT_AI_SHAPE, 'customPrompt'),
  sourceControlAi: (v) =>
    isStrictAi(v, V.salvageSourceControlAiFields, SOURCE_AI_SHAPE, 'instructionsByOperation'),
  gitlabProjects: objectOf({
    pinned: arrOf(isStrMap('host path')),
    recent: arrOf(isStrMap('host path lastOpenedAt'))
  }),
  voice: objectOf(V.VOICE_FIELD_CHECKS),
  aiVaultSearch: objectOf({
    enabled: V.isBool,
    historyDays: nullOr(numRange(1, AI_VAULT_SEARCH_HISTORY_DAYS_MAX, true))
  }),
  mobilePairingInterface: isPairingInterface,
  runtimePairingInterface: isPairingInterface,
  paneHeaderHiddenButtons: arrOf(V.isOneOf(HIDEABLE_PANE_HEADER_BUTTONS)),
  keybindings: recordOf(V.anyKey, isStrArray),
  managedAccountDisplayNames: objectOf({ claude: opt(plainStrMap), codex: opt(plainStrMap) }),
  bunAotRolloutEnrolledChannels: optBoolObj('next stable'),
  wslDriveRuntimeAsk: objectOf({
    notNowUntil: opt(isFiniteNumber),
    accountHold: opt(objectOf({ distro: V.isStr, previousWslDistro: V.isNullOrStr })),
    answeredProjectIds: opt(isStrArray),
    globalDefaultDeclined: opt(V.isBool)
  })
} as const satisfies Partial<Record<keyof GlobalSettings, Check>>
