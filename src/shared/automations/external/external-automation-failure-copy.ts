// English remains the host/CLI wire fallback; the renderer translates only these Orca-owned errors.
export const OPENCLAW_AUTOMATION_FAILURE_COPY = {
  invalidInventory: 'OpenClaw returned an invalid automation job list.',
  incompleteInventory:
    'OpenClaw returned an incomplete automation job list. Manage these jobs in OpenClaw.',
  localGatewayRequired:
    'OpenClaw on this computer uses a Gateway on another machine. Manage its automations there.'
} as const

/** OpenClaw answered: a retry would say the same, and its jobs cannot be managed from here. */
export function isDefiniteOpenClawAnswer(error: string | null): boolean {
  return (
    error === OPENCLAW_AUTOMATION_FAILURE_COPY.localGatewayRequired ||
    error === OPENCLAW_AUTOMATION_FAILURE_COPY.incompleteInventory
  )
}
