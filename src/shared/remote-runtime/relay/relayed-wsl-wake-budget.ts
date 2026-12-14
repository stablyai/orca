/**
 * How long a person's call to a relayed WSL host waits while the host wakes from an idle stop.
 * A distro boot plus Orca's own start takes 20-25 s; the 15 s call budget gave up first, though
 * the wake went on. Both ends use it: the asking desktop for its call, the paired machine for the
 * link it opens to the host. Only a person's call gets it: a poll never starts the host (E9).
 */
export const RELAYED_WSL_WAKE_BUDGET_MS = 60_000

/** A person's call outlasted the wake budget: the host is still starting, and a retry may land. */
export const RELAYED_WSL_HOST_STILL_STARTING_ERROR_CODE = 'relayed_wsl_host_still_starting'
