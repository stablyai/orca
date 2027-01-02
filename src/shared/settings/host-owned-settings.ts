import {
  isAutomaticSwitchingOn,
  type AutomaticSwitchPreferences
} from './automatic-account-switching'
import * as z from 'zod'
import type { GlobalSettings } from './global-settings-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { resolveAutomaticUpdateMode } from '../updater/automatic-update-mode'
import { HOST_OWNED_INTEGRATIONS, type HostOwnedIntegration } from './host-owned-integrations'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '../agent-accounts/automatic-switch-providers'
import {
  finiteTimestamp,
  mergeAutomaticAccountSwitchHandledCuts
} from './automatic-switch-walk-cuts'
export * from './automatic-switch-walk-cuts'
import {
  ProviderAccountOrderSchema,
  ProviderAccountOrderUpdateSchema
} from './provider-account-order-schema'
import { PausedAccountsSchema } from './paused-accounts'
import { HOST_SETTINGS_WRITABLE_WHEN_REPORTED } from './host-setting-write-compatibility'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import { PromptSuggestionPredictorSchema } from '../native-chat/prompt-suggestions/prompt-suggestion-predictor-schema'
import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../orchestration/workers/nested-worker-depth'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT,
  TERMINAL_THEME_NAME_MAX_LENGTH
} from '../terminal-themes/terminal-theme-defaults'
import { customAcpAgentsSchema, normalizeCustomAcpAgents } from '../acp/custom-acp-agents'
import { customCliAgentsSchema, normalizeCustomCliAgents } from '../agent-launch/custom-cli-agents'

/** Where a setting is saved: on the host the Settings picker names, or on the computer showing Settings. */
export type SettingScope = 'host' | 'this-computer'

export { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS }
export type AutomaticAccountSwitchProvider = (typeof AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)[number]
export type AccountCooldowns = Partial<
  Record<AutomaticAccountSwitchProvider, Record<string, number>>
>
export type AutomaticAccountSwitchHandledCuts = Partial<
  Record<AutomaticAccountSwitchProvider, string[]>
>
export type AutomaticAccountSwitchFloors = Partial<Record<AutomaticAccountSwitchProvider, number>>
export type AutomaticAccountSwitchSettings = AutomaticSwitchPreferences & {
  accountCooldowns?: AccountCooldowns
  // Refusal time + 5h. Older versions treat equality with the end as a guess, so offset exact provider matches by 1ms.
  accountFallbackCooldowns?: AccountCooldowns
  automaticAccountSwitchHandledCuts?: AutomaticAccountSwitchHandledCuts
  // When a person last picked the host account or turned switching off; earlier quota stops never switch.
  automaticAccountSwitchFloors?: AutomaticAccountSwitchFloors
  // Read-only upgrade floor from pre-cooldown settings.json; never written.
  automaticAccountSwitchHistory?: Partial<
    Record<AutomaticAccountSwitchProvider, { through?: unknown }>
  >
}
export { cutCooldownResetAt } from './account-fallback-cooldowns'

export function automaticAccountSwitchAfter(
  settings: AutomaticAccountSwitchSettings,
  provider?: AutomaticAccountSwitchProvider
): number {
  if (!isAutomaticSwitchingOn(settings, provider)) {
    return Infinity
  }
  if (!provider) {
    return 0
  }
  return Math.max(
    finiteTimestamp(settings.automaticAccountSwitchHistory?.[provider]?.through),
    finiteTimestamp(settings.automaticAccountSwitchFloors?.[provider])
  )
}
/** A person decided what the host runs: quota stops that ended by `now` no longer move it. */
export function dismissAutomaticAccountSwitchCuts(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchFloors'>,
  providers: readonly AutomaticAccountSwitchProvider[],
  now = Date.now()
): Required<Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchFloors'>> {
  const floors: AutomaticAccountSwitchFloors = {}
  for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
    const floor = Math.max(
      finiteTimestamp(settings.automaticAccountSwitchFloors?.[provider]),
      providers.includes(provider) ? now : 0
    )
    if (floor > 0) {
      floors[provider] = floor
    }
  }
  return { automaticAccountSwitchFloors: floors }
}
export function readAutomaticAccountSwitchHandledCuts(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>,
  provider: AutomaticAccountSwitchProvider
): Set<string> {
  const raw = settings.automaticAccountSwitchHandledCuts?.[provider]
  return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [])
}
export function restoreAutomaticAccountSwitchProviderMap<T>(
  current: Partial<Record<AutomaticAccountSwitchProvider, T>> | undefined,
  provider: AutomaticAccountSwitchProvider,
  previous: T | undefined
): Partial<Record<AutomaticAccountSwitchProvider, T>> | undefined {
  const next = { ...current }
  if (previous === undefined) {
    delete next[provider]
  } else {
    next[provider] = previous
  }
  return Object.keys(next).length > 0 ? next : undefined
}
export function nextAutomaticAccountSwitchState(
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider,
  cooldownKey: string | undefined,
  resetAt: number,
  handledCutIds: readonly string[],
  now: number,
  extraCooldowns?: Readonly<Record<string, number>>
): Pick<AutomaticAccountSwitchSettings, 'accountCooldowns' | 'automaticAccountSwitchHandledCuts'> {
  const nextCooldowns: Record<string, number> = {}
  const addCooldowns = (source: Readonly<Record<string, number>> | undefined) => {
    for (const [key, until] of Object.entries(source ?? {})) {
      if (Number.isFinite(until) && until > now) {
        nextCooldowns[key] = Math.max(nextCooldowns[key] ?? 0, until)
      }
    }
  }
  addCooldowns(settings.accountCooldowns?.[provider])
  if (cooldownKey && Number.isFinite(resetAt) && resetAt > now) {
    nextCooldowns[cooldownKey] = Math.max(nextCooldowns[cooldownKey] ?? 0, resetAt)
  }
  addCooldowns(extraCooldowns)
  const seen = readAutomaticAccountSwitchHandledCuts(settings, provider)
  return {
    accountCooldowns: { ...settings.accountCooldowns, [provider]: nextCooldowns },
    automaticAccountSwitchHandledCuts: {
      ...settings.automaticAccountSwitchHandledCuts,
      [provider]: mergeAutomaticAccountSwitchHandledCuts(seen, handledCutIds)
    }
  }
}

type HostSetting<S extends z.ZodType> = {
  schema: S
  /** What the host acts on when its profile has no usable value. */
  fallback: z.output<S>
}
const hostSetting = <S extends z.ZodType>(
  schema: () => S,
  fallback: z.output<S>
): HostSetting<S> => ({ schema: lazyZodSchema(schema), fallback })
const hostSwitch = (fallback: boolean): HostSetting<z.ZodBoolean> =>
  hostSetting(() => z.boolean(), fallback)
const strictAgents = <T>(fn: (v: unknown, keep?: boolean) => T[]) =>
  hostSetting(() => z.array(z.unknown()).transform((v) => fn(v, false)), [])

import { declaredFor } from './declared-settings'

const HOST_SWITCHES = declaredFor('change-on-host')
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same keys, each as a switch with its default.
const DECLARED = Object.fromEntries(
  Object.entries(HOST_SWITCHES).map(([key, byDefault]) => [key, hostSwitch(byDefault)])
) as Record<keyof typeof HOST_SWITCHES, HostSetting<z.ZodBoolean>>

/** Settings a host reads for its own work, so Settings edits them on the host its picker names.
 *  Hosts report them in this order. */
const HOST_OWNED_SETTINGS = {
  branchPrefix: hostSetting(() => z.enum(['git-username', 'custom', 'none']), 'git-username'),
  branchPrefixCustom: hostSetting(() => z.string(), ''),
  workspaceDir: hostSetting(() => z.string(), ''),
  nestWorkspaces: hostSwitch(true),
  refreshLocalBaseRefOnWorktreeCreate: hostSwitch(false),
  localBaseRefSuggestionDismissed: hostSwitch(false),
  codexShareHistoryAcrossAccounts: hostSwitch(true),
  codexHideChatsFromCodexApp: hostSwitch(false),
  ...DECLARED,
  providerAccountOrder: hostSetting(() => ProviderAccountOrderSchema, {}),
  automaticAccountSwitching: hostSwitch(false),
  automaticAccountSwitchingByProvider: hostSetting(() => {
    const b = z.boolean().optional()
    return z.object({
      claude: b,
      codex: b,
      antigravity: b,
      opencode: b,
      devin: b,
      muse: b
    } satisfies Record<AutomaticAccountSwitchProvider, z.ZodType>)
  }, {}),
  pausedAccounts: hostSetting(() => PausedAccountsSchema, {}),
  deleteChatHistoryWithWorkspace: hostSwitch(false),
  deleteOrcaChatsWithWorkspace: hostSwitch(false),
  deleteAgentTranscriptsWithWorkspace: hostSwitch(false),
  nativeChatAutoName: hostSwitch(true),
  // On for new profiles only; a profile saved without a choice stays off (keepResumeOnRestartOffForExistingProfiles).
  nativeChatResumeWorkOnRestart: hostSwitch(false),
  antigravityChatNaming: hostSwitch(false),
  nativeChatAutoContinueAfterUsageLimit: hostSwitch(true),
  nativeChatIdleStopMinutes: hostSetting(
    () => z.number().min(0),
    DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES
  ),
  nativeChatIdleCompaction: hostSwitch(true),
  nativeChatBackgroundCompaction: hostSwitch(false),
  nativeChatClaudeArtifactTool: hostSwitch(false),
  nativeChatPromptSuggestionsFallback: hostSwitch(false),
  nativeChatPromptSuggestionPredictor: hostSetting(() => PromptSuggestionPredictorSchema, {
    mode: 'auto'
  }),
  nativeChatInheritShellEnvironment: hostSwitch(true),
  // Names are filtered when a chat starts (normalizeNativeChatShellEnvironmentVariables).
  nativeChatShellEnvironmentVariables: hostSetting(() => z.array(z.string()), []),
  // Launches the host starts itself (CLI, orchestration workers); desktop launches send their own.
  agentDefaultSurface: hostSetting(() => z.enum(['chat', 'terminal']), 'terminal'),
  terminalScopeHistoryByWorktree: hostSwitch(true),
  // Unbounded catalog check omitted so custom/plugin and newer-host theme IDs survive mixed versions.
  terminalThemeDark: hostSetting(
    () => z.string().max(TERMINAL_THEME_NAME_MAX_LENGTH),
    DEFAULT_TERMINAL_THEME_DARK
  ),
  terminalThemeLight: hostSetting(
    () => z.string().max(TERMINAL_THEME_NAME_MAX_LENGTH),
    DEFAULT_TERMINAL_THEME_LIGHT
  ),
  terminalUseSeparateLightTheme: hostSwitch(true),
  // Retired with Orca's Antigravity server; still accepted so older clients' updates don't fail.
  antigravityGoogleSignIn: hostSetting(() => z.enum(['auto', 'agy', 'orca']), 'auto'),
  antigravityServerAutoUpdateEnabled: hostSwitch(true),
  // On for new profiles only; a profile saved without a choice stays off (normalizeLoadedGlobalSettings).
  artifactSharingEnabled: hostSwitch(false),
  agentSkillSharingEnabled: hostSwitch(false),
  nestedWorkerMaxDepth: hostSetting(() => z.number().int().min(1), NESTED_WORKER_MAX_DEPTH_DEFAULT),
  orchestrationWorkerAutoReleaseEnabled: hostSwitch(true),
  // The host that runs a worker answers its permission prompts, so the value must live there.
  orchestrationCoordinatorApprovalsEnabled: hostSwitch(false),
  serverAutomaticUpdates: hostSwitch(true),
  // The host that owns the clone does the repacking.
  experimentalShallowCloneRepack: hostSwitch(false),
  giteaApiBaseUrl: hostSetting(() => z.string().nullable(), null),
  customAcpAgents: strictAgents(normalizeCustomAcpAgents),
  customCliAgents: strictAgents(normalizeCustomCliAgents)
} satisfies {
  [K in keyof GlobalSettings]?: HostSetting<z.ZodType<Exclude<GlobalSettings[K], undefined>>>
}

export type HostOwnedSettingKey = keyof typeof HOST_OWNED_SETTINGS
type HostOwnedSettingShape = {
  [K in HostOwnedSettingKey]: (typeof HOST_OWNED_SETTINGS)[K]['schema']
}

export const HostOwnedSettingsSchema = z.object(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same keys, each mapped to its own schema; Object.fromEntries loses the pairing.
  Object.fromEntries(
    Object.entries(HOST_OWNED_SETTINGS).map(([key, { schema }]) => [key, schema])
  ) as HostOwnedSettingShape
)

export type HostOwnedSettings = z.output<typeof HostOwnedSettingsSchema>

/** The host-owned settings that are plain on/off switches. */
export type HostOwnedSwitchKey = {
  [K in HostOwnedSettingKey]: HostOwnedSettings[K] extends boolean ? K : never
}[HostOwnedSettingKey]

export const HOST_OWNED_SETTING_KEYS = HostOwnedSettingsSchema.keyof().options

/** A host without the service behind one of these leaves it out of its reply. */
export type WithholdableHostOwnedSettingKey = 'artifactSharingEnabled' | 'agentSkillSharingEnabled'

type HostWriteKey =
  | HostOwnedSettingKey
  | HostOwnedIntegration
  | 'experimentalAccountSwitching'
  // COMPAT: hosts from before Slack question cards were on for everyone still list it.
  | 'experimentalSlackQuestionCards'

/** What a host reports: every key it has, each one it also accepts listed in `hostSettingWrites`. */
export type ReportedHostOwnedSettings = Omit<HostOwnedSettings, WithholdableHostOwnedSettingKey> &
  Partial<Pick<HostOwnedSettings, WithholdableHostOwnedSettingKey>> & {
    // COMPAT: older desktop clients read/clear this key to opt out of automaticAccountSwitching on an upgraded host.
    experimentalAccountSwitching?: boolean
    hostSettingWrites: HostWriteKey[]
  }

/** These limit what agents and the CLI may do, so only a person at a paired Orca desktop app may change them. */
export const PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS: readonly HostOwnedSettingKey[] = [
  // Sharing shell history can expose commands from other workspaces.
  'terminalScopeHistoryByWorktree',
  'codexTerminalServerIsolation',
  'artifactSharingEnabled',
  'agentSkillSharingEnabled',
  'nestedWorkerMaxDepth',
  'orchestrationWorkerAutoReleaseEnabled',
  // Lets an agent allow a worker's permission prompt, so no agent, CLI, phone or browser may turn it on.
  'orchestrationCoordinatorApprovalsEnabled',
  // Selects host executables and env vars, so only a person at a paired desktop app may change them.
  'customAcpAgents',
  'customCliAgents'
]

/** Host settings that travel by settings.mutateAgentLaunch instead of settings.update. */
const AGENT_LAUNCH_HOST_SETTINGS: readonly (keyof GlobalSettings)[] = [
  'agentPermissionDefault',
  'agentPermissionOverrides'
]

/** The desktop pushes these to its WSL hosts (pushWslOrcadHostChatAutoName), so there they follow this computer. */
const PUSHED_TO_WSL_HOSTS: readonly (keyof GlobalSettings)[] = [
  'nativeChatAutoName',
  'antigravityChatNaming'
]

/** `host` for every setting declared above. Other host settings still on their own transports (agent
 *  defaults, notifications, workspace cleanup) are not declared yet, so only label a row whose setting you checked. */
export function settingScope(key: keyof GlobalSettings, onWslHost = false): SettingScope {
  const hostOwned = key in HostOwnedSettingsSchema.shape || AGENT_LAUNCH_HOST_SETTINGS.includes(key)
  return hostOwned && !(onWslHost && PUSHED_TO_WSL_HOSTS.includes(key)) ? 'host' : 'this-computer'
}

/** Whether the host that sent `settings` accepts a write to `key` (settings.update is strict). */
export function hostAcceptsSettingWrite(
  settings: Readonly<Record<string, unknown>>,
  key: HostOwnedSettingKey
): boolean {
  const accepted = settings.hostSettingWrites
  return Array.isArray(accepted)
    ? accepted.includes(key)
    : HOST_SETTINGS_WRITABLE_WHEN_REPORTED.has(key)
}

/** Optional fields for the strict settings.update schema. */
export const HOST_OWNED_SETTING_UPDATE_SHAPE = {
  ...HostOwnedSettingsSchema.partial().shape,
  // COMPAT: accept legacy opt-out writes from older desktops (null or experimentalAccountSwitching: false).
  automaticAccountSwitching: lazyZodSchema(() =>
    z.union([z.boolean(), z.null().transform(() => false)]).optional()
  ),
  automaticAccountSwitchingByProvider: lazyZodSchema(() =>
    z.partialRecord(z.enum(AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS), z.boolean()).optional()
  ),
  experimentalAccountSwitching: lazyZodSchema(() => z.literal(false).optional()),
  providerAccountOrder: lazyZodSchema(() => ProviderAccountOrderUpdateSchema.optional()),
  pausedAccounts: lazyZodSchema(() => PausedAccountsSchema.strict().optional()),
  customAcpAgents: lazyZodSchema(() => customAcpAgentsSchema.optional()),
  customCliAgents: lazyZodSchema(() => customCliAgentsSchema.optional())
}

/** A host's reported value, or undefined when an older host neither reports nor accepts the key. */
export function readHostOwnedSetting<K extends HostOwnedSettingKey>(
  settings: Readonly<Record<string, unknown>>,
  key: K
): HostOwnedSettings[K] | undefined {
  const parsed = HostOwnedSettingsSchema.shape[key].safeParse(settings[key])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shape[key] is the schema whose output is HostOwnedSettings[K]; TS cannot correlate the generic index.
  return parsed.success ? (parsed.data as HostOwnedSettings[K]) : undefined
}

/** The value the host acts on: its saved value, or the fallback when it has none. */
export function resolveHostOwnedSetting<K extends HostOwnedSettingKey>(
  settings: Readonly<Record<string, unknown>>,
  key: K,
  keepExtras = true
): HostOwnedSettings[K] {
  if (keepExtras && (key === 'customAcpAgents' || key === 'customCliAgents')) {
    const fn = key === 'customAcpAgents' ? normalizeCustomAcpAgents : normalizeCustomCliAgents
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: key narrows to the custom-agent array key.
    return fn(settings[key]) as HostOwnedSettings[K]
  }
  const declared: { [P in HostOwnedSettingKey]: { fallback: HostOwnedSettings[P] } } =
    HOST_OWNED_SETTINGS
  return readHostOwnedSetting(settings, key) ?? declared[key].fallback
}

/** Whether a server with no window installs updates by itself: the switch once someone set it, else
 *  the update mode of the profile it shares with a desktop. */
export function serverUpdatesItself(settings: Readonly<Record<string, unknown>>): boolean {
  return (
    readHostOwnedSetting(settings, 'serverAutomaticUpdates') ??
    resolveAutomaticUpdateMode(settings) === 'auto'
  )
}

/** Every key the host has, so a client can show its value; `withheld` names the ones it has no service for. */
export function projectHostOwnedSettings(
  settings: Readonly<Record<string, unknown>>,
  withheld: readonly WithholdableHostOwnedSettingKey[] = []
): ReportedHostOwnedSettings {
  const withheldKeys: ReadonlySet<string> = new Set(withheld)
  const reported = HOST_OWNED_SETTING_KEYS.filter((key) => !withheldKeys.has(key))
  const automaticAccountSwitching = resolveHostOwnedSetting(settings, 'automaticAccountSwitching')
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every key but the withheld ones is resolved to its schema type.
    ...(Object.fromEntries(
      reported.map((key) => [key, resolveHostOwnedSetting(settings, key, false)])
    ) as Omit<HostOwnedSettings, WithholdableHostOwnedSettingKey>),
    serverAutomaticUpdates: serverUpdatesItself(settings),
    experimentalAccountSwitching: automaticAccountSwitching,
    hostSettingWrites: [
      ...reported,
      ...HOST_OWNED_INTEGRATIONS,
      ...(automaticAccountSwitching ? (['experimentalAccountSwitching'] as const) : [])
    ]
  }
}
