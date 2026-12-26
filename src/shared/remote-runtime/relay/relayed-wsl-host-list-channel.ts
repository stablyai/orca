/** Main → renderer: a paired machine's relayed-host socket is ready again (or a list read on it
 *  failed before then), so the window reads that machine's WSL host list on the new socket. */
export const RELAYED_WSL_HOST_LIST_STALE_CHANNEL = 'runtimeEnvironments:relayedWslHostListStale'
