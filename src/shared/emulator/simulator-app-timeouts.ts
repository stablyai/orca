// Large app bundles take minutes on a cold simulator.
export const SIMULATOR_INSTALL_TIMEOUT_MS = 5 * 60_000
export const SIMULATOR_LAUNCH_TIMEOUT_MS = 45_000

// The host first lists devices, up to twice at 15 s each. Its own error, not a client timeout,
// should reach the CLI user.
const HOST_LOOKUP_MARGIN_MS = 45_000
export const EMULATOR_INSTALL_RPC_TIMEOUT_MS = SIMULATOR_INSTALL_TIMEOUT_MS + HOST_LOOKUP_MARGIN_MS
export const EMULATOR_LAUNCH_RPC_TIMEOUT_MS = SIMULATOR_LAUNCH_TIMEOUT_MS + HOST_LOOKUP_MARGIN_MS
