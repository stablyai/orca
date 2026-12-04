import * as z from 'zod'
import type { GlobalSettings } from './global-settings-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { OrderedAccountProvider } from '../agent-accounts/provider-account-order'
import type { AccountOrderAdvance } from '../agent-accounts/next-account-in-order'
import {
  ProviderAccountOrderSchema,
  ProviderAccountOrderUpdateSchema
} from './provider-account-order-schema'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT,
  TERMINAL_THEME_NAME_MAX_LENGTH
} from '../terminal-themes/terminal-theme-defaults'

export const AutomaticAccountSwitchingSchema = lazyZodSchema(() =>
  z.strictObject({ acceptedAt: z.number().int().positive() }).nullable()
)
export type AutomaticAccountSwitching = z.output<typeof AutomaticAccountSwitchingSchema>
export type AutomaticAccountSwitchProvider = OrderedAccountProvider | 'antigravity'
export type AutomaticAccountSwitchHistory = Partial<
  Record<
    AutomaticAccountSwitchProvider,
    {
      through: number
      cancelledThrough?: number
      advances: (AccountOrderAdvance & { exhaustedAt: number })[]
    }
  >
>
export type AutomaticAccountSwitchSettings = {
  experimentalAccountSwitching?: boolean
  automaticAccountSwitching?: AutomaticAccountSwitching
  automaticAccountSwitchHistory?: AutomaticAccountSwitchHistory
}
export const automaticAccountSwitchHistoryWrites = new WeakSet<object>()
export const AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS = ['claude', 'codex', 'antigravity'] as const

export function cancelAutomaticAccountSwitchCuts(
  settings: AutomaticAccountSwitchSettings,
  providers: readonly AutomaticAccountSwitchProvider[],
  now = Date.now()
) {
  const history = { ...settings.automaticAccountSwitchHistory }
  for (const provider of providers) {
    const previous = history[provider]
    history[provider] = {
      through: previous?.through ?? 0,
      advances: previous?.advances ?? [],
      cancelledThrough: Math.max(previous?.cancelledThrough ?? 0, now)
    }
  }
  const patch = { automaticAccountSwitchHistory: history }
  automaticAccountSwitchHistoryWrites.add(patch)
  return patch
}
export function automaticAccountSwitchAcceptedAt(settings?: AutomaticAccountSwitching) {
  const timestamp = settings?.acceptedAt
  return timestamp && Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : undefined
}
export function automaticAccountSwitchAfter(
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider
): number {
  if (settings.experimentalAccountSwitching !== true) {
    return Infinity
  }
  const acceptedAt = automaticAccountSwitchAcceptedAt(settings.automaticAccountSwitching)
  const history = settings.automaticAccountSwitchHistory?.[provider]
  return acceptedAt === undefined
    ? Infinity
    : Math.max(acceptedAt - 1, history?.through ?? 0, history?.cancelledThrough ?? 0)
}

/** Settings a host reads for its own work, so Settings edits them on the host its picker names. */
const HostOwnedSettingsSchema = z.object({
  branchPrefix: z.enum(['git-username', 'custom', 'none']),
  branchPrefixCustom: z.string(),
  nestWorkspaces: z.boolean(),
  refreshLocalBaseRefOnWorktreeCreate: z.boolean(),
  localBaseRefSuggestionDismissed: z.boolean(),
  codexShareHistoryAcrossAccounts: z.boolean(),
  experimentalAccountSwitching: z.boolean(),
  providerAccountOrder: ProviderAccountOrderSchema,
  automaticAccountSwitching: AutomaticAccountSwitchingSchema,
  deleteChatHistoryWithWorkspace: z.boolean(),
  deleteOrcaChatsWithWorkspace: z.boolean(),
  deleteAgentTranscriptsWithWorkspace: z.boolean(),
  nativeChatAutoName: z.boolean(),
  nativeChatAutoContinueAfterUsageLimit: z.boolean(),
  nativeChatIdleStopMinutes: z.number().min(0),
  nativeChatInheritShellEnvironment: z.boolean(),
  // Names are filtered when a chat starts (normalizeNativeChatShellEnvironmentVariables).
  nativeChatShellEnvironmentVariables: z.array(z.string()),
  // Launches the host starts itself (CLI, orchestration workers); desktop launches send their own.
  agentDefaultSurface: z.enum(['chat', 'terminal']),
  // Unbounded catalog check omitted so custom/plugin and newer-host theme IDs survive mixed versions.
  terminalThemeDark: z.string().max(TERMINAL_THEME_NAME_MAX_LENGTH),
  terminalThemeLight: z.string().max(TERMINAL_THEME_NAME_MAX_LENGTH),
  terminalUseSeparateLightTheme: z.boolean(),
  // Retired with Orca's Antigravity server; still accepted so older clients' updates don't fail.
  antigravityGoogleSignIn: z.enum(['auto', 'agy', 'orca']),
  antigravityServerAutoUpdateEnabled: z.boolean()
} satisfies { [K in keyof GlobalSettings]?: z.ZodType<Exclude<GlobalSettings[K], undefined>> })

export type HostOwnedSettings = z.output<typeof HostOwnedSettingsSchema>
export type HostOwnedSettingKey = keyof HostOwnedSettings

/** What the host acts on when its profile has no value. */
const HOST_OWNED_SETTING_FALLBACKS: HostOwnedSettings = {
  branchPrefix: 'git-username',
  branchPrefixCustom: '',
  nestWorkspaces: true,
  refreshLocalBaseRefOnWorktreeCreate: false,
  localBaseRefSuggestionDismissed: false,
  codexShareHistoryAcrossAccounts: true,
  experimentalAccountSwitching: false,
  providerAccountOrder: {},
  automaticAccountSwitching: null,
  deleteChatHistoryWithWorkspace: false,
  deleteOrcaChatsWithWorkspace: false,
  deleteAgentTranscriptsWithWorkspace: false,
  nativeChatAutoName: true,
  nativeChatAutoContinueAfterUsageLimit: false,
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatInheritShellEnvironment: true,
  nativeChatShellEnvironmentVariables: [],
  agentDefaultSurface: 'terminal',
  terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
  terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
  terminalUseSeparateLightTheme: true,
  antigravityGoogleSignIn: 'auto',
  antigravityServerAutoUpdateEnabled: true
}

export const HOST_OWNED_SETTING_KEYS = HostOwnedSettingsSchema.keyof().options

/** Optional fields for the strict settings.update schema. */
export const HOST_OWNED_SETTING_UPDATE_SHAPE = {
  ...HostOwnedSettingsSchema.partial().shape,
  providerAccountOrder: lazyZodSchema(() => ProviderAccountOrderUpdateSchema.optional())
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

/** Every key, always present, so a client can tell this host accepts it (settings.update is strict). */
export function projectHostOwnedSettings(
  settings: Readonly<Record<string, unknown>>
): HostOwnedSettings {
  return HostOwnedSettingsSchema.parse(
    Object.fromEntries(
      HOST_OWNED_SETTING_KEYS.map((key) => [key, resolveHostOwnedSetting(settings, key)])
    )
  )
}
