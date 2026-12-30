/** Output main sent before its numbering met the provider's, and how to place it against the reattach snapshot. */
export type EarlyAttachOutput = {
  /** Where the snapshot ends, in the numbering all later output carries. */
  snapshotSeq: number
  snapshotKittyKeyboardFlags?: number
  /** Output numbered up to here still carries the old numbering. */
  sentThrough: number
  /** Added to an old number, gives the new one. */
  shift: number
}

/** Moves output sent under the old numbering to the new one; later output is already there. */
export function placeEarlyAttachOutput<Meta extends { seq?: number }>(
  early: Pick<EarlyAttachOutput, 'sentThrough' | 'shift'>,
  meta: Meta | undefined
): Meta | undefined {
  return meta?.seq !== undefined && meta.seq <= early.sentThrough
    ? { ...meta, seq: meta.seq + early.shift }
    : meta
}
