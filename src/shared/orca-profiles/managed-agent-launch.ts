import type { AgentStartupSettings } from '../agent-launch/startup/agent-startup-plan-inputs'
import { managedAgentPolicy } from './managed-device-policy'
import { isManagedPermissionMode, type ManagedPermissionMode } from './orca-managed-policy'

export class ManagedAgentLaunchError extends Error {}

export function deviceAllowsAgent(agent: string): boolean {
  return !managedAgentPolicy || managedAgentPolicy.allowedAgents.some((id) => id === agent)
}

export function deviceAllowsMode(mode: unknown): mode is ManagedPermissionMode {
  return (
    isManagedPermissionMode(mode) && !!managedAgentPolicy?.allowedPermissionModes.includes(mode)
  )
}

export function managedPermissionMode(
  agent: string,
  requested: unknown,
  origin: 'root' | { agent: string; mode: unknown }
): ManagedPermissionMode | undefined {
  if (!managedAgentPolicy) {
    return undefined
  }
  if (!deviceAllowsAgent(agent)) {
    throw new ManagedAgentLaunchError(
      'Agent not allowed by device policy. Select a permitted agent.'
    )
  }
  if (origin !== 'root' && (!deviceAllowsAgent(origin.agent) || !deviceAllowsMode(origin.mode))) {
    throw new ManagedAgentLaunchError('A permitted parent launch is required by device policy.')
  }
  const mode =
    requested !== undefined
      ? requested
      : origin === 'root'
        ? managedAgentPolicy.defaultPermissionMode
        : origin.mode
  if (!deviceAllowsMode(mode) || (origin !== 'root' && origin.mode === 'ask' && mode !== 'ask')) {
    throw new ManagedAgentLaunchError(
      'Missing or forbidden agent permission mode. Start a new permitted session.'
    )
  }
  return mode
}

type RecordedChat = { provider: string; permissionMode?: string; launchArgs?: readonly string[] }

export function assertManagedChatStart(
  record: RecordedChat,
  basis: {
    permissionMode?: string
    readOnly: string | null
    launchEnv(): Record<string, string>
    commandSettings(): AgentStartupSettings
  }
): void {
  if (!managedAgentPolicy) {
    return
  }
  if (
    !managedChatMatches(record) ||
    (basis.readOnly
      ? basis.permissionMode !== 'ask' || !deviceAllowsMode('ask')
      : basis.permissionMode !== record.permissionMode) ||
    Object.keys(basis.launchEnv()).length
  ) {
    throw new Error('This recorded chat cannot start under the current device policy.')
  }
  assertManagedAgentSettings(record.provider, basis.commandSettings())
}

export function managedChatMatches(
  record: RecordedChat | null | undefined,
  target?: { agent: string; permissionMode?: string }
): boolean {
  return (
    !managedAgentPolicy ||
    Boolean(
      record &&
      deviceAllowsAgent(record.provider) &&
      deviceAllowsMode(record.permissionMode) &&
      !record.launchArgs?.length &&
      (!target ||
        (target.agent === record.provider &&
          (target.permissionMode === undefined || target.permissionMode === record.permissionMode)))
    )
  )
}

export function assertManagedAgentSettings(agent: string, settings: AgentStartupSettings): void {
  if (!managedAgentPolicy) {
    return
  }
  const selected = managedAgentPolicy.allowedAgents.find((id) => id === agent)
  if (!selected) {
    throw new ManagedAgentLaunchError(
      'Agent not allowed by device policy. Select a permitted agent.'
    )
  }
  if (
    settings.agentCmdOverrides?.[selected]?.trim() ||
    settings.agentDefaultArgs?.[selected]?.trim() ||
    Object.keys(settings.agentDefaultEnv?.[selected] ?? {}).length
  ) {
    throw new ManagedAgentLaunchError(
      'Remove custom agent commands, arguments and environment overrides before a managed launch.'
    )
  }
}

// Reject before permissive wire schemas can strip a caller's override and substitute defaults.
const launchOverrides = [
  'agentArgs',
  'extraAgentArgs',
  'args',
  'argv',
  'launchArgs',
  'agentCommand',
  'command',
  'cmd',
  'cmdOverrides',
  'agentCmdOverrides',
  'wrapper',
  'shellOverride',
  'agentEnv',
  'accountEnv',
  'env',
  'envToDelete',
  'startupAgentArgs',
  'startupExtraAgentArgs',
  'startupAccountEnv',
  'startupCommand',
  'startupEnv',
  'startupLaunchConfig',
  'launchConfig',
  'reuseTerminal'
]

export function hasLaunchOverrides(input: unknown): boolean {
  if (!input || typeof input !== 'object') {
    return false
  }
  return Object.entries(input).some(([key, value]) =>
    launchOverrides.includes(key)
      ? value !== undefined && !(key === 'agentArgs' && value === null)
      : (key === 'target' ||
          key === 'create' ||
          key === 'sessionOptions' ||
          key === 'chatOptions' ||
          key === 'options' ||
          key === 'launchPreferences') &&
        hasLaunchOverrides(value)
  )
}

export function requestedPermissionMode(
  ...groups: (Readonly<Record<string, unknown>> | undefined)[]
): unknown {
  let selected: unknown
  for (const group of groups) {
    if (!group) {
      continue
    }
    for (const mode of [group.permissionMode, group.mode]) {
      if (mode !== undefined) {
        if (selected !== undefined && selected !== mode) {
          throw new ManagedAgentLaunchError('Conflicting agent permission modes. Choose one mode.')
        }
        selected = mode
      }
    }
  }
  return selected
}
