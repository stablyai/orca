/** Why the terminal daemon did not start. Closed list: messages and paths never leave the machine. */
export const DAEMON_START_FAILURE_CAUSES = [
  'startup_timeout',
  'launchctl_timeout',
  'launchd_slot_busy',
  'launchd_job_unverified',
  'launchd_deadline',
  'child_timeout',
  'child_exited',
  'endpoint_taken',
  'endpoint_owner_unclear',
  'daemon_silent',
  'connection_lost',
  'crash_loop',
  'permission_denied',
  'disk_unwritable',
  'path_unusable',
  'other'
] as const
export type DaemonStartFailureCause = (typeof DAEMON_START_FAILURE_CAUSES)[number]

/** What the start was doing; a timeout alone would not say. */
export const DAEMON_START_STAGES = [
  'prepare',
  'find_running',
  'check_running',
  'launch',
  'connect',
  'older_daemons'
] as const
export type DaemonStartStage = (typeof DAEMON_START_STAGES)[number]
