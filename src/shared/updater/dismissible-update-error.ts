import type { UpdateStatus } from './update-status-types'

/** False while a downloaded update waits behind the error: its install failed, or it needs a manual package install. */
export function isDismissibleUpdateError(status: UpdateStatus): boolean {
  return (
    status.state === 'error' &&
    !status.recovery &&
    // An incomplete server update reports an install that already ended, so nothing waits behind it.
    (status.failurePhase !== 'install' || status.messageCode === 'serveUpdateIncomplete')
  )
}
