import type { UpdateStatus } from './update-status-types'

/** False while the error still leads to an update: one to install, one macOS is staging, or a required one. */
export function isDismissibleUpdateError(status: UpdateStatus): boolean {
  return (
    status.state === 'error' &&
    status.retryAction !== 'install' &&
    status.messageCode !== 'macStagingTimeout' &&
    !status.recovery &&
    !status.requiredByTeam
  )
}
