/** The CLI dials a WSL host's saved loopback address itself, so a host whose bridge is down hears
 *  nothing; it asks the desktop, which decides, to reconnect the host. */
export const HOST_WSL_RECONNECT_CAPABILITY = 'host.wsl-reconnect.v1' as const

/** Desktop RPC; resolves once the host answers, and fails when the desktop may not reconnect it. */
export const WSL_HOST_RECONNECT_METHOD = 'runtimeEnvironment.reconnectWslHost'
