import type { SmokeDisplayConfig } from '../../quibo/smoke-display'

export type E2EConfig = {
  enabled: boolean
  headless: boolean
  exposeStore: boolean
  layoutCacheOracle: boolean
  userDataDir: string | null
  /** ORCA_E2E_TERMINAL_PARKING_DELAY_MS shortens hidden-view parking delays; null retains production timing. */
  terminalParkingDelayMs: number | null
  /** ORCA_E2E_TERMINAL_RETENTION_LIMIT shrinks hidden unparkable retention; null retains production budget (12). */
  terminalRetentionLimit: number | null
  /** QUIBO_SMOKE_DISPLAY=1 shows a fixed machine in smoke screenshots; null everywhere else. */
  smokeDisplay: SmokeDisplayConfig | null
}

type E2EConfigInput = {
  headless?: boolean
  exposeStore?: boolean
  layoutCacheOracle?: boolean
  userDataDir?: string | null
  terminalParkingDelayMs?: number | null
  terminalRetentionLimit?: number | null
  smokeDisplay?: SmokeDisplayConfig | null
}

export function createE2EConfig(input: E2EConfigInput): E2EConfig {
  const userDataDir = input.userDataDir?.trim() || null
  const headless = Boolean(input.headless)
  const exposeStore = Boolean(input.exposeStore)
  const layoutCacheOracle = Boolean(input.layoutCacheOracle)
  const terminalParkingDelayMs =
    typeof input.terminalParkingDelayMs === 'number' &&
    Number.isFinite(input.terminalParkingDelayMs) &&
    input.terminalParkingDelayMs > 0
      ? input.terminalParkingDelayMs
      : null
  // Why: a worktree count — only a positive integer is a meaningful budget.
  const terminalRetentionLimit =
    typeof input.terminalRetentionLimit === 'number' &&
    Number.isInteger(input.terminalRetentionLimit) &&
    input.terminalRetentionLimit > 0
      ? input.terminalRetentionLimit
      : null

  return {
    enabled: headless || exposeStore || userDataDir !== null,
    headless,
    exposeStore,
    layoutCacheOracle,
    userDataDir,
    terminalParkingDelayMs,
    terminalRetentionLimit,
    smokeDisplay: input.smokeDisplay ?? null
  }
}
