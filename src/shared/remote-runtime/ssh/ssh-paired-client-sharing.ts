import type { SshTarget } from './ssh-types'

/** On unless the user turned it off; a missing target (removed host) is never shared. */
export function isSharedWithPairedClients(
  target: Pick<SshTarget, 'relayToPairedClients'> | null | undefined
): boolean {
  return target != null && target.relayToPairedClients !== false
}
