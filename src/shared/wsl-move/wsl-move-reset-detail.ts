/** What stopped a move whose reset reason is `other`. Telemetry sends these as they are. */
export const WSL_MOVE_RESET_DETAIL_VALUES = [
  // The host already has a row with this id that differs.
  'group_conflict',
  'project_conflict',
  'folder_conflict',
  'host_not_this_distro',
  'host_update_needed',
  'host_status_failed',
  'host_unavailable',
  'host_refused_request',
  'host_save_failed',
  'host_reply_invalid',
  // The host answered with an error that is none of the above.
  'host_error',
  'local_file_error',
  'unlisted'
] as const

export type WslMoveResetDetail = (typeof WSL_MOVE_RESET_DETAIL_VALUES)[number]

/** The code a host sent with its error, kept beside the message that names the failed step. */
export function wslMoveHostErrorCode(error: unknown): { hostErrorCode?: string } {
  return error instanceof Error &&
    'hostErrorCode' in error &&
    typeof error.hostErrorCode === 'string'
    ? { hostErrorCode: error.hostErrorCode }
    : {}
}
