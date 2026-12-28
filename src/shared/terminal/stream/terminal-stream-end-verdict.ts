import {
  encodeTerminalStreamFrame,
  encodeTerminalStreamText,
  TerminalStreamOpcode
} from './terminal-stream-protocol'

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

/** One terminal's end on a shared binary channel, where every hop closes the channel on `type: 'end'`.
 *  The id is nested because older relays renumber a top-level one; older windows ignore this event. */
export function channelTerminalStreamEnd({ streamId, verdict }: TerminalStreamEnd) {
  return { type: 'terminal-ended', ended: { streamId, verdict } }
}

const OLDER_WINDOW_END_SUFFIX = ' (terminal ended)'

/** The same end for older windows, as an error frame since relays never renumber binary frames.
 *  Stale waits for a new terminal; no-PTY retries with backoff. Other wordings retry at once. */
export function olderWindowTerminalStreamEnd({ streamId, verdict }: TerminalStreamEnd): Uint8Array {
  const code = verdict === 'exited' ? 'terminal_handle_stale' : 'no_connected_pty'
  return encodeTerminalStreamFrame({
    opcode: TerminalStreamOpcode.Error,
    streamId,
    seq: 0,
    payload: encodeTerminalStreamText(code + OLDER_WINDOW_END_SUFFIX)
  })
}

export function isOlderWindowTerminalStreamEnd(message: string): boolean {
  return message.endsWith(OLDER_WINDOW_END_SUFFIX)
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
