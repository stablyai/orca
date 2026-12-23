import * as z from 'zod'
import type { GlobalSettings } from './global-settings-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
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
import * as permissionReviewer from './external-permission-reviewer-settings'
import { PausedAccountsSchema } from './paused-accounts'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../orchestration/workers/nested-worker-depth'
import * as terminalThemes from '../terminal-themes/terminal-theme-defaults'

/** Where a setting is saved: on the host the Settings picker names, or on the computer showing Settings. */
export type SettingScope = 'host' | 'this-computer'

export type AutomaticAccountSwitching = boolean
export { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS }
export type AutomaticAccountSwitchProvider = (typeof AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)[number]
export type AccountCooldowns = Partial<
  Record<AutomaticAccountSwitchProvider, Record<string, number>>
>
export type AutomaticAccountSwitchHandledCuts = Partial<
  Record<AutomaticAccountSwitchProvider, string[]>
>
export type AutomaticAccountSwitchFloors = Partial<Record<AutomaticAccountSwitchProvider, number>>
export type AutomaticAccountSwitchSettings = {
  automaticAccountSwitching?: AutomaticAccountSwitching
  accountCooldowns?: AccountCooldowns
  // The cooldowns Orca guessed because the limit named no reset, each as the value it wrote.
  accountFallbackCooldowns?: AccountCooldowns
  automaticAccountSwitchHandledCuts?: AutomaticAccountSwitchHandledCuts
  // When a person last picked the host account or turned switching off; earlier quota stops never switch.
  automaticAccountSwitchFloors?: AutomaticAccountSwitchFloors
  // Read-only upgrade floor from pre-cooldown settings.json; never written.
  automaticAccountSwitchHistory?: Partial<
    Record<AutomaticAccountSwitchProvider, { through?: unknown }>
  >
}
export { DEFAULT_ACCOUNT_COOLDOWN_MS, cutCooldownResetAt } from './account-fallback-cooldowns'

export function automaticAccountSwitchAfter(
  settings: AutomaticAccountSwitchSettings,
  provider?: AutomaticAccountSwitchProvider
): number {
  if (settings.automaticAccountSwitching !== true) {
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

/** Settings a host reads for its own work, so Settings edits them on the host its picker names. */
const HostOwnedSettingsSchema = z.object({
  branchPrefix: z.enum(['git-username', 'custom', 'none']),
  branchPrefixCustom: z.string(),
  workspaceDir: z.string(),
  nestWorkspaces: z.boolean(),
  refreshLocalBaseRefOnWorktreeCreate: z.boolean(),
  localBaseRefSuggestionDismissed: z.boolean(),
  codexShareHistoryAcrossAccounts: z.boolean(),
  providerAccountOrder: ProviderAccountOrderSchema,
  automaticAccountSwitching: z.boolean(),
  pausedAccounts: PausedAccountsSchema,
  deleteChatHistoryWithWorkspace: z.boolean(),
  deleteOrcaChatsWithWorkspace: z.boolean(),
  deleteAgentTranscriptsWithWorkspace: z.boolean(),
  nativeChatAutoName: z.boolean(),
  antigravityChatNaming: z.boolean(),
  nativeChatAutoContinueAfterUsageLimit: z.boolean(),
  nativeChatIdleStopMinutes: z.number().min(0),
  nativeChatIdleCompaction: z.boolean(),
  nativeChatBackgroundCompaction: z.boolean(),
  nativeChatClaudeArtifactTool: z.boolean(),
  nativeChatInheritShellEnvironment: z.boolean(),
  // Names are filtered when a chat starts (normalizeNativeChatShellEnvironmentVariables).
  nativeChatShellEnvironmentVariables: z.array(z.string()),
  // Launches the host starts itself (CLI, orchestration workers); desktop launches send their own.
  agentDefaultSurface: z.enum(['chat', 'terminal']),
  terminalScopeHistoryByWorktree: z.boolean(),
  // Unbounded catalog check omitted so custom/plugin and newer-host theme IDs survive mixed versions.
  terminalThemeDark: z.string().max(terminalThemes.TERMINAL_THEME_NAME_MAX_LENGTH),
  terminalThemeLight: z.string().max(terminalThemes.TERMINAL_THEME_NAME_MAX_LENGTH),
  terminalUseSeparateLightTheme: z.boolean(),
  // Retired with Orca's Antigravity server; still accepted so older clients' updates don't fail.
  antigravityGoogleSignIn: z.enum(['auto', 'agy', 'orca']),
  antigravityServerAutoUpdateEnabled: z.boolean(),
  artifactSharingEnabled: z.boolean(),
  agentSkillSharingEnabled: z.boolean(),
  nestedWorkerMaxDepth: z.number().int().min(1),
  orchestrationWorkerAutoReleaseEnabled: z.boolean(),
  // The host that runs a worker answers its permission prompts, so the value must live there.
  orchestrationCoordinatorApprovalsEnabled: z.boolean(),
  // Lets a chosen tool-free Orca agent review permission prompts on this host; paired-desktop writable only.
  externalPermissionReviewer: permissionReviewer.ExternalPermissionReviewerSettingsSchema,
  experimentalSlackQuestionCards: z.boolean(),
  giteaApiBaseUrl: z.string().nullable()
} satisfies { [K in keyof GlobalSettings]?: z.ZodType<Exclude<GlobalSettings[K], undefined>> })

export type HostOwnedSettings = z.output<typeof HostOwnedSettingsSchema>
export type HostOwnedSettingKey = keyof HostOwnedSettings

/** What the host acts on when its profile has no value. */
const HOST_OWNED_SETTING_FALLBACKS: HostOwnedSettings = {
  branchPrefix: 'git-username',
  branchPrefixCustom: '',
  workspaceDir: '',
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
  antigravityChatNaming: false,
  nativeChatAutoContinueAfterUsageLimit: true,
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatIdleCompaction: true,
  nativeChatBackgroundCompaction: false,
  nativeChatClaudeArtifactTool: false,
  nativeChatInheritShellEnvironment: true,
  nativeChatShellEnvironmentVariables: [],
  agentDefaultSurface: 'terminal',
  terminalScopeHistoryByWorktree: true,
  terminalThemeDark: terminalThemes.DEFAULT_TERMINAL_THEME_DARK,
  terminalThemeLight: terminalThemes.DEFAULT_TERMINAL_THEME_LIGHT,
  terminalUseSeparateLightTheme: true,
  antigravityGoogleSignIn: 'auto',
  antigravityServerAutoUpdateEnabled: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: NESTED_WORKER_MAX_DEPTH_DEFAULT,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false,
  externalPermissionReviewer: permissionReviewer.DEFAULT_EXTERNAL_PERMISSION_REVIEWER_SETTINGS,
  experimentalSlackQuestionCards: false,
  giteaApiBaseUrl: null
}

export const HOST_OWNED_SETTING_KEYS = HostOwnedSettingsSchema.keyof().options

/** A host without the service behind one of these leaves it out of its reply. */
export type WithholdableHostOwnedSettingKey = 'artifactSharingEnabled' | 'agentSkillSharingEnabled'

type HostWriteKey = HostOwnedSettingKey | HostOwnedIntegration | 'experimentalAccountSwitching'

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
  'artifactSharingEnabled',
  'agentSkillSharingEnabled',
  'nestedWorkerMaxDepth',
  'orchestrationWorkerAutoReleaseEnabled',
  // Lets an agent allow a worker's permission prompt, so no agent, CLI, phone or browser may turn it on.
  'orchestrationCoordinatorApprovalsEnabled',
  // Lets another agent approve permission prompts on this host, so only a paired desktop app may change it.
  'externalPermissionReviewer'
]

// COMPAT(host-setting-writes): hosts older than `hostSettingWrites` accept exactly the keys they report from this set.
const HOST_SETTINGS_WRITABLE_WHEN_REPORTED: ReadonlySet<string> = new Set<HostOwnedSettingKey>([
  'branchPrefix',
  'branchPrefixCustom',
  'nestWorkspaces',
  'refreshLocalBaseRefOnWorktreeCreate',
  'localBaseRefSuggestionDismissed',
  'codexShareHistoryAcrossAccounts',
  'deleteChatHistoryWithWorkspace',
  'deleteOrcaChatsWithWorkspace',
  'deleteAgentTranscriptsWithWorkspace',
  'nativeChatAutoContinueAfterUsageLimit',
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

/** `host` for every setting declared above. Host settings still on their own transports (agent launch,
 *  notifications, workspace cleanup) are not declared yet, so only label a row whose setting you checked. */
export function settingScope(key: keyof GlobalSettings): SettingScope {
  return key in HostOwnedSettingsSchema.shape ? 'host' : 'this-computer'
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
  experimentalAccountSwitching: lazyZodSchema(() => z.literal(false).optional()),
  providerAccountOrder: lazyZodSchema(() => ProviderAccountOrderUpdateSchema.optional()),
  pausedAccounts: lazyZodSchema(() => PausedAccountsSchema.strict().optional())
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
  key: K
): HostOwnedSettings[K] {
  return readHostOwnedSetting(settings, key) ?? HOST_OWNED_SETTING_FALLBACKS[key]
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
      reported.map((key) => [key, resolveHostOwnedSetting(settings, key)])
    ) as Omit<HostOwnedSettings, WithholdableHostOwnedSettingKey>),
    experimentalAccountSwitching: automaticAccountSwitching,
    hostSettingWrites: [
      ...reported,
      ...HOST_OWNED_INTEGRATIONS,
      ...(automaticAccountSwitching ? (['experimentalAccountSwitching'] as const) : [])
    ]
  }
}
