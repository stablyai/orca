/** The host machine's vitals, as `stats.system` reports them. Bytes for sizes; null means unknown. */
export type SystemStats = {
  hostname: string
  platform: string
  uptimeSeconds: number
  cpu: {
    /** Whole-machine busy share, 0–100. */
    usagePercent: number | null
    cores: number
    /** Null on Windows, which has no load average. */
    loadAverage1m: number | null
  }
  memory: { total: number; used: number; usagePercent: number }
  /** The volume holding the home directory. */
  disk: { total: number; free: number } | null
  /** Null when the machine has no battery or it cannot be read. */
  battery: { percent: number; pluggedIn: boolean } | null
}
