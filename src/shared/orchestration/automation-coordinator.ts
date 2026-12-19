/** A process with no Orca terminal (a systemd unit, cron job or script) names itself `automation:<id>` to coordinate a Run.
 * Its mailbox is the Run inbox. */
export const AUTOMATION_COORDINATOR_PREFIX = 'automation:'

const AUTOMATION_COORDINATOR_RE = /^automation:[A-Za-z][A-Za-z0-9._-]{0,63}$/

export function isAutomationCoordinatorAddress(value: unknown): boolean {
  return typeof value === 'string' && AUTOMATION_COORDINATOR_RE.test(value)
}

/** Looks like an automation address but is malformed; refuse it rather than treat it as a terminal handle. */
export function isMalformedAutomationCoordinatorAddress(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.startsWith(AUTOMATION_COORDINATOR_PREFIX) &&
    !AUTOMATION_COORDINATOR_RE.test(value)
  )
}

/** Pane-key parsers need exactly one ':', so this two-colon key never parses as a stable or legacy pane key.
 * Run lookup compares parsed leaves; a bare `automation:<uuid>` would share a terminal's leaf identity. */
const AUTOMATION_COORDINATOR_KEY_PREFIX = 'automation:coordinator:'

export function automationCoordinatorPaneKey(address: string): string | null {
  return AUTOMATION_COORDINATOR_RE.test(address)
    ? `${AUTOMATION_COORDINATOR_KEY_PREFIX}${address.slice(AUTOMATION_COORDINATOR_PREFIX.length)}`
    : null
}
