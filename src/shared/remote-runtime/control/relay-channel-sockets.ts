import type { RelayClientPlatform } from '../relay/client/relay-client-platform'

/** One channel's Relay sockets: each has a place at the host until it has closed, not just been told to. */
export class RelayChannelSockets {
  readonly platform: RelayClientPlatform
  private open = 0

  constructor(
    platform: RelayClientPlatform,
    private readonly ended: () => boolean,
    private readonly onReleased: (() => void) | undefined
  ) {
    this.platform = {
      ...platform,
      createSocket: (url, events, headers) => {
        this.open += 1
        let counted = true
        const onClose = (code: number, reason: string): void => {
          this.open -= counted ? 1 : 0
          counted = false
          events.onClose(code, reason)
          this.releaseIfClosed()
        }
        return platform.createSocket(url, { ...events, onClose }, headers)
      }
    }
  }

  releaseIfClosed(): void {
    if (this.open === 0 && this.ended()) {
      this.onReleased?.()
    }
  }
}
