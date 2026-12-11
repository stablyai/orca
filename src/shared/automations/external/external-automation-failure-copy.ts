// English remains the host/CLI wire fallback; the renderer translates only these Orca-owned errors.
export const OPENCLAW_AUTOMATION_FAILURE_COPY = {
  invalidInventory: 'OpenClaw returned an invalid automation job list.',
  incompleteInventory:
    'OpenClaw returned an incomplete automation job list. Manage these jobs in OpenClaw.',
  localGatewayRequired:
    'OpenClaw must resolve to a local loopback Gateway to manage automations on this computer.'
} as const
