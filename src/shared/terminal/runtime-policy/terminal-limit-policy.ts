export const TERMINAL_LIMIT_RUNTIME_CAPABILITY = 'terminal.limit-policy.v1' as const
export const MAX_CONFIGURED_TERMINALS = 4096

export type TerminalLimitStatus = {
  deferred?: true
  maxTerminals: number
  systemPtyLimit: number | null
  source: 'environment' | 'saved' | 'default'
  savedUnreadable?: boolean
  editable: boolean
  daemonNonce: string
  usage?: HostTerminalOccupancy
}

/** Terminals on this machine against the cap, as the spawn gate last counted them. */
export type HostTerminalUsage = { terminalsInUse: number; maxTerminals: number }

export type HostTerminalOccupancy = {
  /** Null when another service's occupancy cannot be read completely. */
  terminalsInUse: number | null
  currentServiceLive: number
  currentServiceReserved: number
  /** Other Orca services' live and starting terminals; null if the ledger is unavailable. */
  otherServicesInUse: number | null
}

export type TerminalLimitUpdate = { maxTerminals: number; daemonNonce: string }

export function isConfiguredTerminalLimit(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_CONFIGURED_TERMINALS
  )
}

export function terminalLimitInputMaximum(systemPtyLimit: number | null): number {
  return Math.min(MAX_CONFIGURED_TERMINALS, systemPtyLimit ?? MAX_CONFIGURED_TERMINALS)
}
