export type FleetDashboardSettings = {
  /** Experimental: Fleet page (desktop) and screen (phone) for the hosts and pools this coordinator places work on; off shows and asks nothing. */
  experimentalFleetDashboard?: boolean
  /** Experimental: leases, wake holds, move/resume, placement and worker logins for paired hosts; off
   *  leaves `--on` work as it was. Headless serves turn it on with ORCA_WORKER_FLEET=1. */
  experimentalWorkerFleet?: boolean
  /** Experimental, on a worker host: work its coordinator places here may use computer use (drive
   *  this desktop). Off unless a person on this host turns it on. */
  fleetOfferComputerUse?: boolean
}
