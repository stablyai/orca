import type { EarlyAttachOutput } from './early-attach-output'

/** Only a boundary proved for this image can suppress subsequent replayed output. */
export function provenSpawnResponse<
  Result extends {
    startupCwdSource?: unknown
    historySeeded?: unknown
    snapshotSeq?: number
    snapshotKittyKeyboardFlags?: number
  }
>(result: Result, provedSnapshotSeq?: number, earlyOutput?: EarlyAttachOutput) {
  const { startupCwdSource: _source, historySeeded: _historySeeded, ...response } = result
  const snapshotSeq = provedSnapshotSeq ?? result.snapshotSeq
  return {
    ...response,
    ...(provedSnapshotSeq !== undefined ? { snapshotSeq: provedSnapshotSeq } : {}),
    ...(earlyOutput ? { earlyOutput } : {}),
    ...(typeof snapshotSeq === 'number' ? {} : { snapshotKittyKeyboardFlags: undefined })
  }
}
