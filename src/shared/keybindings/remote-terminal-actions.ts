import type {
  KeybindingDefinition,
  KeybindingInput,
  KeybindingOverrides,
  RemoteTerminalActionId
} from './types'
import { getEffectiveKeybindingsForDefinition } from './effective'
import { keybindingMatchesInput } from './matching-input'

const PREFIX = 'remoteTerminal:'
// Environment ids are UUIDs; the bound keeps a hand-edited keybindings file from naming junk.
const ENVIRONMENT_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/

export function remoteTerminalActionId(environmentId: string): RemoteTerminalActionId {
  return `${PREFIX}${environmentId}`
}

export function isRemoteTerminalActionId(value: string): value is RemoteTerminalActionId {
  return value.startsWith(PREFIX) && ENVIRONMENT_ID.test(value.slice(PREFIX.length))
}

export function remoteTerminalEnvironmentId(actionId: string): string | null {
  return isRemoteTerminalActionId(actionId) ? actionId.slice(PREFIX.length) : null
}

/** One Shortcuts row per paired server; unbound until the user picks a chord. */
export function remoteTerminalKeybindingDefinition(
  environment: { id: string; name: string },
  copy: { title: string; group: string }
): KeybindingDefinition {
  return {
    id: remoteTerminalActionId(environment.id),
    title: copy.title,
    group: copy.group,
    scope: 'global',
    // Why: the chord exists to reach the server from anywhere, a shell prompt included.
    allowInTerminal: true,
    searchKeywords: [
      'shortcut',
      'terminal',
      'new',
      'remote',
      'server',
      environment.name.toLowerCase()
    ],
    defaultBindings: { darwin: [], linux: [], win32: [] }
  }
}

/** The paired server whose New Terminal chord this key press is, if any. */
export function findRemoteTerminalForInput(
  environments: readonly { id: string; name: string }[],
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined
): string | null {
  for (const environment of environments) {
    const definition = remoteTerminalKeybindingDefinition(environment, { title: '', group: '' })
    const bindings = getEffectiveKeybindingsForDefinition(definition, platform, overrides)
    if (bindings.some((binding) => keybindingMatchesInput(binding, input, platform))) {
      return environment.id
    }
  }
  return null
}
