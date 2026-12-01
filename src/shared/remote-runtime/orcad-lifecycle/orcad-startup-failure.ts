/** orcad prints this before a startup error, so clients can read its verdict from orcad.log. */
export const ORCAD_STARTUP_FAILURE_PREFIX = 'orcad: failed to start:'

// Bounded so a hostile log tail cannot backtrack quadratically.
const HELD_DATA_ROOT_OWNER =
  /\(pid ([1-9][0-9]*), started [^)\n]{0,64}\) already owns the data root/u

/** The pid orcad named when the log's last startup failure refused a data root that a live orcad on this machine and boot owns. */
export function heldDataRootPidFromOrcadLog(log: string): string | null {
  const last = log.lastIndexOf(ORCAD_STARTUP_FAILURE_PREFIX)
  if (last === -1) {
    return null
  }
  const failure = log.slice(last)
  // Node prints the refusal's own `code` property after its stack; transient lock_held races name no owner.
  if (!failure.includes("code: 'orcad_instance_lock_held'")) {
    return null
  }
  return HELD_DATA_ROOT_OWNER.exec(failure)?.[1] ?? null
}
