import type { LinearConnectionStatus } from './workspace-types'

export const LINEAR_CONNECTION_CHOICES = ['claude', 'apiKey'] as const

/** How a host reaches Linear for Tasks. `apiKey` also covers Orca's own Linear sign-in. */
export type LinearConnectionChoice = (typeof LINEAR_CONNECTION_CHOICES)[number]

export function isLinearConnectionChoice(value: unknown): value is LinearConnectionChoice {
  return LINEAR_CONNECTION_CHOICES.some((choice) => choice === value)
}

export function linearConnectionOf(item: { viaClaude?: true }): LinearConnectionChoice {
  return item.viaClaude ? 'claude' : 'apiKey'
}

export function linearStatusConnection(
  status: Pick<LinearConnectionStatus, 'connected' | 'connectionChoice'>
): LinearConnectionChoice | null {
  return status.connectionChoice ?? (status.connected ? 'apiKey' : null)
}
