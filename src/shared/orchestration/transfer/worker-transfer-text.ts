import type { FleetTranslate } from '../fleet-dashboard/fleet-dashboard-text'
import type { WorkerTransfer } from './worker-transfer-contract'

/** One transfer from the given worker's side: "Shared with …" or "Shared from …". */
export function workerTransferText(
  t: FleetTranslate,
  transfer: WorkerTransfer,
  dispatchId: string
): string {
  const outgoing = transfer.fromDispatchId === dispatchId
  const other = outgoing
    ? transfer.toDispatchId
      ? `${transfer.toDispatchId} (${transfer.toHost})`
      : transfer.toHost
    : `${transfer.fromDispatchId} (${transfer.fromHost})`
  const what =
    transfer.kind === 'commits'
      ? t('fleet.transfer.commits', '{{n}} commits at {{ref}}', {
          n: transfer.commitCount,
          ref: transfer.ref ?? '?'
        })
      : t('fleet.transfer.files', '{{n}} files in {{inbox}}', {
          n: transfer.files.length,
          inbox: transfer.inbox ?? '?'
        })
  return outgoing
    ? t('fleet.transfer.sharedWith', 'Shared with {{other}}: {{what}}', { other, what })
    : t('fleet.transfer.sharedFrom', 'Shared from {{other}}: {{what}}', { other, what })
}
