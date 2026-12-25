import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import type { CloseSocketOptions } from './remote-runtime-shared-control-types'

export function refreshRemoteRuntimeSharedControl(
  { replaceReady }: { replaceReady?: true },
  control: {
    intentionallyClosed: boolean
    ready: boolean
    close: (error: Error, options: CloseSocketOptions) => void
    open: () => void
  }
): void {
  if (!control.intentionallyClosed && (!control.ready || replaceReady)) {
    control.close(
      remoteRuntimeUnavailableError('Refreshing remote runtime control transport.'),
      // A working socket's requests were sent on it, so no other socket can answer them.
      { preserveReadyWaitersAndPendingRequests: !control.ready }
    )
    control.open()
  }
}
