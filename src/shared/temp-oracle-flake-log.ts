// TEMP(oracle-flake): CI-only ordering log for the slept-pane wake; remove before merge.
export function oracleFlakeLog(entry: Record<string, unknown>): void {
  const log = ((globalThis as { __fob?: unknown[] }).__fob ??= [])
  if (log.length < 800) {
    log.push({ t: Math.round(performance.now()), ...entry })
  }
}
