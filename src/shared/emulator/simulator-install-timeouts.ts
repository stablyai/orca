// Large app bundles take minutes on a cold simulator.
export const SIMULATOR_INSTALL_TIMEOUT_MS = 5 * 60_000

// Outlasts the host's install so its own error, not a client timeout, reaches the CLI user.
export const EMULATOR_INSTALL_RPC_TIMEOUT_MS = SIMULATOR_INSTALL_TIMEOUT_MS + 30_000
