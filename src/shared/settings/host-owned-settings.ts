import * as z from 'zod'
import type { GlobalSettings } from './global-settings-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { HOST_OWNED_INTEGRATIONS, type HostOwnedIntegration } from './host-owned-integrations'
import {
  ProviderAccountOrderSchema,
  ProviderAccountOrderUpdateSchema
} from './provider-account-order-schema'
import { PausedAccountsSchema } from './paused-accounts'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../orchestration/workers/nested-worker-depth'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT,
  TERMINAL_THEME_NAME_MAX_LENGTH
} from '../terminal-themes/terminal-theme-defaults'

export * from './automatic-account-switch-settings'

/** Where a setting is saved: on the host the Settings picker names, or on the computer showing Settings. */
export type SettingScope = 'host' | 'this-computer'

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
  deleteTopoChatsWithWorkspace: z.boolean(),
  deleteAgentTranscriptsWithWorkspace: z.boolean(),
  nativeChatAutoName: z.boolean(),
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
  terminalThemeDark: z.string().max(TERMINAL_THEME_NAME_MAX_LENGTH),
  terminalThemeLight: z.string().max(TERMINAL_THEME_NAME_MAX_LENGTH),
  terminalUseSeparateLightTheme: z.boolean(),
  // Retired with Topo's Antigravity server; still accepted so older clients' updates don't fail.
  antigravityGoogleSignIn: z.enum(['auto', 'agy', 'topo']),
  antigravityServerAutoUpdateEnabled: z.boolean(),
  artifactSharingEnabled: z.boolean(),
  agentSkillSharingEnabled: z.boolean(),
  nestedWorkerMaxDepth: z.number().int().min(1),
  orchestrationWorkerAutoReleaseEnabled: z.boolean(),
  // The host that runs a worker answers its permission prompts, so the value must live there.
  orchestrationCoordinatorApprovalsEnabled: z.boolean(),
  cloudWebSessionsEnabled: z.boolean(),
  cloudWebSessionMirrorSettings: z.boolean(),
  cloudWebSessionMirrorLayout: z.boolean(),
  cloudWebSessionRepoIds: z.array(z.string().min(1).max(300)).max(200).nullable(),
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
  deleteTopoChatsWithWorkspace: false,
  deleteAgentTranscriptsWithWorkspace: false,
  nativeChatAutoName: true,
  nativeChatAutoContinueAfterUsageLimit: true,
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatIdleCompaction: true,
  nativeChatBackgroundCompaction: false,
  nativeChatClaudeArtifactTool: false,
  nativeChatInheritShellEnvironment: true,
  nativeChatShellEnvironmentVariables: [],
  agentDefaultSurface: 'terminal',
  terminalScopeHistoryByWorktree: true,
  terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
  terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
  terminalUseSeparateLightTheme: true,
  antigravityGoogleSignIn: 'auto',
  antigravityServerAutoUpdateEnabled: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: NESTED_WORKER_MAX_DEPTH_DEFAULT,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false,
  cloudWebSessionsEnabled: false,
  cloudWebSessionMirrorSettings: true,
  cloudWebSessionMirrorLayout: true,
  cloudWebSessionRepoIds: null,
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

/** These limit what agents and the CLI may do, so only a person at a paired Topo desktop app may change them. */
export const PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS: readonly HostOwnedSettingKey[] = [
  // Sharing shell history can expose commands from other workspaces.
  'terminalScopeHistoryByWorktree',
  'artifactSharingEnabled',
  'agentSkillSharingEnabled',
  'nestedWorkerMaxDepth',
  'orchestrationWorkerAutoReleaseEnabled',
  // Lets an agent allow a worker's permission prompt, so no agent, CLI, phone or browser may turn it on.
  'orchestrationCoordinatorApprovalsEnabled',
  'cloudWebSessionsEnabled',
  // A web session's browser must not widen the repos it is shown.
  'cloudWebSessionRepoIds'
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
  'deleteTopoChatsWithWorkspace',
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
