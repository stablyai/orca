import { hostCopyEnglish, type HostCopyCode } from './host-copy'

export type HostCopyErrorData = {
  hostCopy: { code: HostCopyCode; params?: Record<string, string> }
}

/** A host failure in Orca's own words: the English `message` every reader shows, plus the code and
 *  params a newer reader translates, which the runtime RPC sends as `error.data`. */
export class HostCopyError extends Error {
  readonly data: HostCopyErrorData

  constructor(code: HostCopyCode, params?: Record<string, string>, options?: ErrorOptions) {
    // No name of its own, so logs and `String(error)` read as they did before.
    super(hostCopyEnglish(code, params), options)
    this.data = { hostCopy: { code, ...(params ? { params } : {}) } }
  }
}

/** The host copy code on an RPC error's `data`; null from older hosts and other errors. */
export function hostCopyDataCode(data: unknown): string | null {
  const hostCopy =
    typeof data === 'object' && data !== null && 'hostCopy' in data ? data.hostCopy : null
  const code =
    typeof hostCopy === 'object' && hostCopy !== null && 'code' in hostCopy ? hostCopy.code : null
  return typeof code === 'string' ? code : null
}
