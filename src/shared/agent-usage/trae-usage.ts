export const TRAE_USAGE_LABEL = 'TRAE CN'

// null hides missing installations and signed-out sessions.
export type TraeUsage =
  | { status: 'available'; balance: string; remainingPercent?: number }
  | { status: 'unlimited' | 'unavailable' }
  | null
