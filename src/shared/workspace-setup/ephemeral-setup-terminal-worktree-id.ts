// Setup terminals have no worktree; brand panel IDs so RPC routes them through floating scope instead of unresolved remote selectors (#6789).
const EPHEMERAL_SETUP_TERMINAL_WORKTREE_ID_PREFIX = 'ephemeral-setup-terminal:'

const PINNED_HOST = /^ephemeral-setup-terminal:@([^@]*)@/

/** Brand setup IDs idempotently for runtime floating-terminal routing. With a host (null for this
 *  computer) the terminal runs there; without one it follows the focused runtime. */
export function brandEphemeralSetupTerminalWorktreeId(
  panelId: string,
  hostEnvironmentId?: string | null
): string {
  if (isEphemeralSetupTerminalWorktreeId(panelId)) {
    return panelId
  }
  const pin =
    hostEnvironmentId === undefined ? '' : `@${encodeURIComponent(hostEnvironmentId ?? '')}@`
  return `${EPHEMERAL_SETUP_TERMINAL_WORKTREE_ID_PREFIX}${pin}${panelId}`
}

/** The host a setup terminal was branded for, null for this computer; undefined without one. */
export function ephemeralSetupTerminalHost(worktreeId: string): string | null | undefined {
  const pinned = PINNED_HOST.exec(worktreeId)?.[1]
  return pinned === undefined ? undefined : decodeURIComponent(pinned) || null
}

export function isEphemeralSetupTerminalWorktreeId(worktreeId: string): boolean {
  return worktreeId.startsWith(EPHEMERAL_SETUP_TERMINAL_WORKTREE_ID_PREFIX)
}

/** The synthetic worktree id a workspace selector names, without its `id:` prefix; null for any other selector. */
export function ephemeralSetupTerminalSelectorId(selector: string): string | null {
  const worktreeId = selector.startsWith('id:') ? selector.slice(3) : selector
  return isEphemeralSetupTerminalWorktreeId(worktreeId) ? worktreeId : null
}
