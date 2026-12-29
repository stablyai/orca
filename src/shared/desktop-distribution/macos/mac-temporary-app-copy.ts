/** macOS runs a quarantined app from a read-only mount that vanishes when it quits. */
export function macTemporaryCopyIdOf(path: string): string | null {
  return /\/AppTranslocation\/([^/]+)(?:\/|$)/.exec(path)?.[1] ?? null
}
