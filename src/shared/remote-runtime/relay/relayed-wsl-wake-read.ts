/**
 * The read a client sends only to wake a relayed WSL host Orca stopped idle. The relay judges a
 * link by the request that opens it (wsl-host-phone-reach.ts): `status.get` is a probe that may wake
 * the host only rarely, while any other admitted method is a person's call and always may. This is
 * the cheapest such read: workspace permission, no params, one in-memory value.
 * relayed-wsl-wake-read.test.ts keeps it registered and relayable; a rename must update it here.
 */
export const RELAYED_WSL_WAKE_READ_METHOD = 'ui.getJiraQuickFilters'
