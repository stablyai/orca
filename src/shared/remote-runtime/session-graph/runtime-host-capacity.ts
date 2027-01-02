/** What the answering host had to spare when it answered; a hint for people and coordinators, not a reservation. */
export type RuntimeHostCapacity = {
  cpuCores: number
  /** 1, 5 and 15 minute averages; null on Windows, which has none. */
  loadAvg: [number, number, number] | null
  memoryTotalBytes: number
  memoryFreeBytes: number
  /** Unfinished agents running on this host; those it reaches over SSH load another machine. */
  activeAgentCount: number
  /** The host's own clock, in ms. */
  sampledAt: number
}
