// Listener widening persists and cannot reverse within the process; follow user-selected reach, not typed addresses.
// Custom loopback addresses may front SSH/proxies needing off-host access; this-computer must stay loopback (STA-2370).
// relay: paired from a Relay offer that advertised no address, so it reaches this host only through
// Orca Relay and never needs the listener widened (#36632).
export type RuntimePairingReach = 'this-computer' | 'network' | 'relay'
