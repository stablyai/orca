import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { PredictiveEchoMode, PredictiveEchoStyle } from './contracts'

export const DEFAULT_PREDICTIVE_ECHO_MODE: PredictiveEchoMode = 'off'
export const DEFAULT_PREDICTIVE_ECHO_STYLE: PredictiveEchoStyle = 'underline'

export type TerminalPredictiveEchoGlobalSettings = {
  /** Remote terminal predictive local echo mode; unset defaults to 'off'. */
  terminalRemotePredictiveEcho?: PredictiveEchoMode
  /** Visual styling for unconfirmed predicted characters on remote terminals; unset defaults to 'underline'. */
  terminalRemotePredictiveEchoStyle?: PredictiveEchoStyle
}

export type PredictiveEchoSettingsSlice = Pick<
  GlobalSettings,
  'terminalRemotePredictiveEcho' | 'terminalRemotePredictiveEchoStyle' | 'hostSettingOverrides'
>

export function parsePredictiveEchoMode(value: unknown): PredictiveEchoMode | undefined {
  return value === 'auto' || value === 'always' || value === 'off' ? value : undefined
}

export function parsePredictiveEchoStyle(value: unknown): PredictiveEchoStyle | undefined {
  return value === 'underline' || value === 'dim' || value === 'none' ? value : undefined
}

export function normalizePredictiveEchoMode(value: unknown): PredictiveEchoMode {
  return parsePredictiveEchoMode(value) ?? DEFAULT_PREDICTIVE_ECHO_MODE
}

export function normalizePredictiveEchoStyle(value: unknown): PredictiveEchoStyle {
  return parsePredictiveEchoStyle(value) ?? DEFAULT_PREDICTIVE_ECHO_STYLE
}

function canonicalRemoteHostId(hostId: string | null | undefined): ExecutionHostId | null {
  const parsed = parseRoutableExecutionHostId(hostId)
  if (!parsed || parsed.kind === 'local') {
    return null
  }
  return parsed.kind === 'ssh'
    ? toSshExecutionHostId(parsed.targetId)
    : toRuntimeExecutionHostId(parsed.environmentId)
}

function readHostOverride(
  settings: PredictiveEchoSettingsSlice | null | undefined,
  hostId: string | null | undefined
): PredictiveEchoMode | undefined {
  const canonical = canonicalRemoteHostId(hostId)
  if (!canonical) {
    return undefined
  }
  return parsePredictiveEchoMode(
    settings?.hostSettingOverrides?.[canonical]?.terminalRemotePredictiveEcho
  )
}

export function resolveEffectivePredictiveEchoMode(
  settings: PredictiveEchoSettingsSlice | null | undefined,
  hostId?: string | null,
  fallbackHostIds?: readonly (string | null | undefined)[]
): PredictiveEchoMode {
  const primary = readHostOverride(settings, hostId)
  if (primary) {
    return primary
  }
  if (fallbackHostIds) {
    for (let i = 0; i < fallbackHostIds.length; i++) {
      const fallback = readHostOverride(settings, fallbackHostIds[i])
      if (fallback) {
        return fallback
      }
    }
  }
  return normalizePredictiveEchoMode(settings?.terminalRemotePredictiveEcho)
}

export function resolveEffectivePredictiveEchoStyle(
  settings: Pick<GlobalSettings, 'terminalRemotePredictiveEchoStyle'> | null | undefined
): PredictiveEchoStyle {
  return normalizePredictiveEchoStyle(settings?.terminalRemotePredictiveEchoStyle)
}
