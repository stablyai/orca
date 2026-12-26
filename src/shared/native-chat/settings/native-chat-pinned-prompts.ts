import type { ExecutionHostId } from '../../execution-host/execution-host'
import { isTerminalAgentQuickCommand } from '../../terminal/quick-commands/terminal-quick-commands'
import type {
  TerminalAgentQuickCommand,
  TerminalQuickCommand
} from '../../terminal/quick-commands/terminal-quick-command-types'

/** A saved agent prompt shown as a button above the message box. Kept beside the Quick Commands,
 *  not in them: older paired apps refuse a whole list that holds a field they don't know. */
export type NativeChatPinnedPrompt = { hostId: string; commandId: string }

const isSame = (a: NativeChatPinnedPrompt, b: NativeChatPinnedPrompt): boolean =>
  a.hostId === b.hostId && a.commandId === b.commandId

export function normalizeNativeChatPinnedPrompts(value: unknown): NativeChatPinnedPrompt[] {
  if (!Array.isArray(value)) {
    return []
  }
  const pins: NativeChatPinnedPrompt[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || !('hostId' in entry && 'commandId' in entry)) {
      continue
    }
    const { hostId, commandId } = entry
    if (typeof hostId !== 'string' || typeof commandId !== 'string' || !hostId || !commandId) {
      continue
    }
    const pin = { hostId, commandId }
    if (!pins.some((other) => isSame(other, pin))) {
      pins.push(pin)
    }
  }
  return pins
}

export function isNativeChatPromptPinned(
  pins: readonly NativeChatPinnedPrompt[],
  pin: NativeChatPinnedPrompt
): boolean {
  return pins.some((other) => isSame(other, pin))
}

/** A new pin goes last, so the buttons a person already knows stay where they are. */
export function withNativeChatPromptPinned(
  pins: readonly NativeChatPinnedPrompt[],
  pin: NativeChatPinnedPrompt,
  pinned: boolean
): NativeChatPinnedPrompt[] {
  const others = pins.filter((other) => !isSame(other, pin))
  if (!pinned) {
    return others
  }
  return others.length === pins.length ? [...pins, pin] : [...pins]
}

/** The pins this chat offers, in pin order: prompts for its own agent, from the commands its
 *  workspace can see. A pin whose command is gone, or not loaded yet, offers nothing. */
export function pinnedNativeChatPrompts(
  pins: readonly NativeChatPinnedPrompt[],
  hosts: readonly { hostId: ExecutionHostId; commands: readonly TerminalQuickCommand[] }[],
  agent: string
): TerminalAgentQuickCommand[] {
  return pins.flatMap((pin) => {
    const command = hosts
      .find((host) => host.hostId === pin.hostId)
      ?.commands.find((candidate) => candidate.id === pin.commandId)
    return command && isTerminalAgentQuickCommand(command) && command.agent === agent
      ? [command]
      : []
  })
}
