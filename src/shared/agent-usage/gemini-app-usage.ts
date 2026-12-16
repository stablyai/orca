export type GeminiAppWindow = {
  usedPercent: number
  resetsAt: number | null
}

export type GeminiAppUsage =
  | { status: 'loading' | 'signIn' | 'notReady' | 'timeout' | 'unavailable' | 'unsupported' }
  | {
      status: 'ok'
      plan: string | null
      current: GeminiAppWindow
      weekly: GeminiAppWindow
      updatedAt: number | null
      fetchedAt: number
    }

export const GEMINI_APP_USAGE_PAGE = 'https://gemini.google.com/usage'
export const GEMINI_APP_FRESH_MS = 15 * 60_000

export function geminiAppExpired(usage: GeminiAppUsage, now: number): boolean {
  return (
    usage.status === 'ok' &&
    (now >= (usage.updatedAt ?? usage.fetchedAt) + GEMINI_APP_FRESH_MS ||
      [usage.current, usage.weekly].some((row) => row.resetsAt !== null && row.resetsAt <= now))
  )
}
