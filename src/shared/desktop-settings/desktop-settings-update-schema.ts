import type { GlobalSettings } from '../settings/global-settings-types'
import { HostOwnedSettingsSchema } from '../settings/host-owned-settings'
import { SettingsUpdateObject } from '../rpc-contract/client-ui/client-settings-params'
import * as Portable from '../settings/settings-file/portable-settings'
import * as G from '../validation/settings-object-guards'
import * as F from '../settings/desktop-settings-field-checks'

type RpcOnlyKey = 'chatNaming' | 'hostNotifications' | 'experimentalAccountSwitching'
const RPC_ONLY = new Set(['chatNaming', 'hostNotifications', 'experimentalAccountSwitching'])
const IGNORED_KEYS = new Set(['terminalScrollbackBytes'])
type SharedRpcKey = Exclude<keyof typeof SettingsUpdateObject.shape, RpcOnlyKey>
const isSharedRpcKey = (k: string): k is SharedRpcKey =>
  !RPC_ONLY.has(k) && Object.hasOwn(SettingsUpdateObject.shape, k)
const own = G.ownValue

type NonDesk = SharedRpcKey | Portable.PortableSettingKey | keyof typeof F.PROT_CHECKS
type Covered = NonDesk | keyof typeof F.DESK_CHECKS
const _EXHAUSTIVE: [
  Exclude<keyof GlobalSettings, Covered>,
  Exclude<Covered, keyof GlobalSettings>,
  Extract<keyof typeof F.DESK_CHECKS, NonDesk>
] extends [never, never, never]
  ? true
  : never = true
void _EXHAUSTIVE

const ALL_CHECKS: Partial<Record<string, F.Check>> = {
  ...F.PROT_CHECKS,
  ...F.DESK_CHECKS,
  ...F.SHARED_RPC_CHECKS,
  ...F.READ_ONLY_SHARED_CHECKS
}
const CLEARABLE = F.keySet(
  'avatarGenerationAgent editorFontSize editorFontWeight editorLineHeight nativeChatAppearance terminalColorOverrides terminalColorOverridesLight terminalMinimumContrastRatio'
)
const ALREADY_SALVAGED = F.keySet(
  'agentCmdOverrides claudeManagedAccounts codexManagedAccounts commitMessageAi sourceControlAi voice'
)
const PRE_NORMALIZED = F.keySet(
  'workspaceDirHistory defaultTuiAgent defaultWorktreeHostId agentDefaultSurface nativeChatAppearance workspaceCleanupPolicy prBotAuthorOverrides terminalRemotePredictiveEcho terminalRemotePredictiveEchoStyle terminalDefaultShell newTabMenuLayout floatingTerminalNewTabMenuLayout terminalCustomThemes appIcon machineName nativeChatShellEnvironmentVariables defaultTaskViewPreset terminalShortcutPolicy disabledTuiAgents customAcpAgents customCliAgents openInApplications allowedUncHosts automaticAccountSwitchingByProvider pausedAccounts giteaApiBaseUrl'
)
const isParser = (x: unknown): x is { safeParse: (v: unknown) => { success: boolean } } =>
  typeof x === 'object' && x !== null && 'safeParse' in x && typeof x.safeParse === 'function'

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
  if (!isSharedRpcKey(k)) {
    return (
      isPort ||
      (own(F.DESK_CHECKS, k)?.(v, mode === 'write', st) ??
        (mode === 'read' && Boolean(own(F.PROT_CHECKS, k)?.(v, false))))
    )
  }
  const fn =
    (mode === 'read' ? own(F.READ_ONLY_SHARED_CHECKS, k) : undefined) ?? own(F.SHARED_RPC_CHECKS, k)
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

/** Validates a desktop settings:set payload before any mutation, mirror or side effect. */
export function validateDesktopSettingsUpdate(
  input: unknown,
  current?: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  if (!G.isActualPlainObject(input)) {
    throw new Error('Invalid settings update: expected a plain object')
  }
  const admitted: Record<string, unknown> = {}
  const invalid: string[] = []
  for (const [k, v] of Object.entries(input)) {
    if (Object.hasOwn(F.PROT_CHECKS, k) || IGNORED_KEYS.has(k)) {
      continue
    }
    const st = current && Object.hasOwn(current, k) ? Reflect.get(current, k) : undefined
    if (
      !G.isReservedPrototypeKey(k) &&
      (v === undefined ? CLEARABLE.has(k) : isValidGlobalSettingValue(k, v, 'write', st))
    ) {
      admitted[k] = v === undefined ? v : (own(ALL_CHECKS, k)?.carry?.(v, st) ?? v)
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
  G.isActualPlainObject(raw) &&
  Object.entries(raw).some(
    ([k, v]) => PRE_NORMALIZED.has(k) && v !== undefined && !isValidGlobalSettingValue(k, v, 'read')
  )

export function sanitizeLoadedGlobalSettings(
  loaded: GlobalSettings,
  defaults: GlobalSettings
): { settings: GlobalSettings; repaired: boolean } {
  let next: Record<string, unknown> | null = null
  for (const [k, v] of Object.entries(loaded)) {
    const res = G.isReservedPrototypeKey(k)
    const known =
      isSharedRpcKey(k) || Portable.isPortableSettingKey(k) || Object.hasOwn(ALL_CHECKS, k)
    const fb: unknown = Object.hasOwn(defaults, k) ? Reflect.get(defaults, k) : undefined
    if (
      !res &&
      (!known ||
        ALREADY_SALVAGED.has(k) ||
        (v === undefined
          ? fb === undefined || CLEARABLE.has(k)
          : isValidGlobalSettingValue(k, v, 'read')))
    ) {
      continue
    }
    const salv = !res && v !== undefined ? own(ALL_CHECKS, k)?.salvage?.(v) : null
    const rep =
      salv && (!Portable.isPortableSettingKey(k) || Portable.isValidPortableSetting(k, salv.value))
        ? salv.value
        : res
          ? undefined
          : fb
    next ??= { ...loaded }
    if (rep !== undefined) {
      next[k] = rep
    } else {
      delete next[k]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: next is a shallow repair of GlobalSettings.
  return { settings: (next ?? loaded) as GlobalSettings, repaired: next !== null }
}
