/** Renderer-visible Cursor account pool. Sessions stay on the host. */

export type CursorAccountUsageView = {
  buckets: { name: string; usedPercent: number }[]
  monthlyPercent: number | null
  resetsAtMs: number | null
  error: string | null
}

export type CursorAccountPoolAccount = {
  id: string
  email: string | null
  displayName: string | null
  hasSession: boolean
  consuming: boolean
  usage: CursorAccountUsageView | null
}

export type CursorAccountPoolState = {
  supported: boolean
  accounts: CursorAccountPoolAccount[]
  consumingId: string | null
  soonestResetAtMs: number | null
  sharedPool: boolean
  error: string | null
}

export const UNSUPPORTED_CURSOR_ACCOUNT_POOL: CursorAccountPoolState = {
  supported: false,
  accounts: [],
  consumingId: null,
  soonestResetAtMs: null,
  sharedPool: false,
  error: null
}
