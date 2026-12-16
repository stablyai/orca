import { PtyIngressHeldSpan } from './pty-ingress-held-span'
import { parsePtyStartupQuery, type PtyStartupQueryScope } from './pty-startup-query'
import type { PtyStartupReplyDelivery } from './pty-startup-reply-delivery'
import {
  combinePtyIngressSourceSpans,
  slicePtyIngressSourceSpan,
  type PtyIngressSourceSpan
} from './pty-startup-ingress-contract'

// Allow relay jitter before releasing torn echoes raw (#12112). Next reads/snapshot barriers usually end the wait;
// only one projection’s echo-shaped bytes on an idle pane are exposed to this guess.
const ECHO_CONTINUATION_HOLD_MS = 500

/** A torn query candidate and a torn reply echo, each held across reads until completed or timed out (then raw). */
export class PtyIngressTornHolds {
  // Why: a torn candidate that never completes must not withhold output indefinitely.
  readonly query: PtyIngressHeldSpan
  readonly echo: PtyIngressHeldSpan
  private forwardedBelStart = -1

  constructor(
    onExpire: (kind: 'release-query' | 'release-echo') => void,
    private readonly emitRaw: (span: PtyIngressSourceSpan) => void,
    private readonly canFinishTitleOrColorQuery: () => boolean
  ) {
    this.query = new PtyIngressHeldSpan(ECHO_CONTINUATION_HOLD_MS, () => onExpire('release-query'))
    this.echo = new PtyIngressHeldSpan(ECHO_CONTINUATION_HOLD_MS, () => onExpire('release-echo'))
  }

  holdEchoUnlessQuery(
    tail: PtyIngressSourceSpan,
    scope: PtyStartupQueryScope,
    delivery: PtyStartupReplyDelivery
  ): boolean {
    // A BEL-led readline echo can also complete a real query (#12112).
    if (this.query.span) {
      const resolved = combinePtyIngressSourceSpans(this.query.span, tail)
      if (parsePtyStartupQuery(resolved.data, 0, scope).kind !== 'none') {
        return false
      }
      this.releaseQuery()
    }
    this.echo.hold(tail)
    if (
      tail.data === '\x07' &&
      this.canFinishTitleOrColorQuery() &&
      !delivery.hasReplyWrittenAt(tail.rawStartSeq)
    ) {
      // Keep the BEL in the matcher so a split readline echo still disappears.
      this.emitRaw(tail)
      this.forwardedBelStart = tail.rawStartSeq
    }
    return true
  }

  forwardedBel(span: PtyIngressSourceSpan): number | undefined {
    return span.rawStartSeq === this.forwardedBelStart ? this.forwardedBelStart : undefined
  }

  unseen(span: PtyIngressSourceSpan): PtyIngressSourceSpan {
    return this.forwardedBel(span) === undefined ? span : slicePtyIngressSourceSpan(span, 1)
  }

  releaseQuery(): void {
    const pending = this.query.take()
    if (pending) {
      this.emitRaw(pending)
    }
  }

  /** Query before echo: it would own earlier bytes, though current classification never arms both. */
  releaseInSourceOrder(includeQuery: boolean): void {
    if (includeQuery) {
      this.releaseQuery()
    }
    const pending = this.echo.take()
    if (pending) {
      this.emitRaw(pending)
    }
  }
}
