// An extra emulator pane binds its own device under its tab id; the workspace's primary binding
// (CLI, agents, the first pane) keeps the bare worktree id.
const PANE_BINDING_SEPARATOR = '\u0000emulator-pane:'

/** A simulator tab whose entityId carries this prefix streams its own device, not the workspace's. */
export const EMULATOR_PANE_BINDING_ENTITY_PREFIX = 'emulator-pane:'

export function emulatorBindingKey(worktreeId: string, pane?: string): string {
  return pane ? `${worktreeId}${PANE_BINDING_SEPARATOR}${pane}` : worktreeId
}

export function isEmulatorPaneBindingKey(key: string): boolean {
  return key.includes(PANE_BINDING_SEPARATOR)
}

/** The pane binding of a simulator tab, or undefined for the workspace's primary pane. */
export function emulatorPaneBindingOfTab(
  tab: { id: string; entityId?: string } | undefined
): string | undefined {
  return tab?.entityId?.startsWith(EMULATOR_PANE_BINDING_ENTITY_PREFIX) ? tab.id : undefined
}
