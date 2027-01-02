export type MissedAutomationRunSettings = {
  /** How many missed scheduled runs this host works on at once after sleep or a restart; null is no limit. */
  missedAutomationRunLimit?: number | null
}
