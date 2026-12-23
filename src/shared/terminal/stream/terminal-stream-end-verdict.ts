export type TerminalStreamEndVerdict = 'exited' | 'unverifiable'

export function parseTerminalStreamEndVerdict(value: unknown): TerminalStreamEndVerdict {
  return value === 'exited' ? 'exited' : 'unverifiable'
}

type TerminalStreamEnd = { type: 'end'; streamId: number; verdict?: unknown }

/** One terminal's `end`, on a request that carries many. */
export function isTerminalStreamEnd(result: unknown): result is TerminalStreamEnd {
  return (
    typeof result === 'object' &&
    result !== null &&
    'type' in result &&
    result.type === 'end' &&
    'streamId' in result &&
    typeof result.streamId === 'number'
  )
}

/** An older host closed the end's whole channel with it, cutting off the channel's other terminals. */
export function markTerminalStreamEndClosedChannel(end: TerminalStreamEnd) {
  return { ...end, closedChannel: true }
}

/** One terminal's end on a shared binary channel. Every hop closes the channel on `type: 'end'`, so it
 *  goes as an error older windows know: stale waits for a new terminal, no-PTY retries with backoff. */
export function channelTerminalStreamEnd({ streamId, verdict }: TerminalStreamEnd) {
  return {
    type: 'error',
    streamId,
    message: verdict === 'exited' ? 'terminal_handle_stale' : 'no_connected_pty',
    // Nested, since older relays renumber a top-level streamId.
    ended: { streamId, verdict }
  }
}

/** The end a `channelTerminalStreamEnd` event carries, or null for any other event. */
export function readChannelTerminalStreamEnd(event: object): TerminalStreamEnd | null {
  const ended = 'ended' in event ? event.ended : null
  return typeof ended === 'object' &&
    ended !== null &&
    'streamId' in ended &&
    typeof ended.streamId === 'number'
    ? {
        type: 'end',
        streamId: ended.streamId,
        verdict: 'verdict' in ended ? ended.verdict : undefined
      }
    : null
}
