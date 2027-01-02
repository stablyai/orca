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

function hostCopyData(data: unknown): object | null {
  const hostCopy =
    typeof data === 'object' && data !== null && 'hostCopy' in data ? data.hostCopy : null
  return typeof hostCopy === 'object' ? hostCopy : null
}

/** The host copy code on an RPC error's `data`; null from older hosts and other errors. */
export function hostCopyDataCode(data: unknown): string | null {
  const hostCopy = hostCopyData(data)
  const code = hostCopy !== null && 'code' in hostCopy ? hostCopy.code : null
  return typeof code === 'string' ? code : null
}

/** The values for that code's slots; only strings, so a malformed one reads as missing. */
export function hostCopyDataParams(data: unknown): Record<string, string> {
  const hostCopy = hostCopyData(data)
  const params = hostCopy !== null && 'params' in hostCopy ? hostCopy.params : null
  return typeof params === 'object' && params !== null
    ? Object.fromEntries(
        Object.entries(params).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      )
    : {}
}
