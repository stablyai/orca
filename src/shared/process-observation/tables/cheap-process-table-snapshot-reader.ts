import { runProcess } from '@orca/process-host'
import {
  CHEAP_PS_ARGS,
  PS_MAX_BUFFER_BYTES,
  ProcessTableCaptureError,
  parseCheapProcessTableRows,
  type CheapProcessTableRow
} from './process-table-snapshot'
import { PS_TIMEOUT_MS } from './process-table-ps-capture'
import {
  createProcessTableSnapshotReader,
  withEvidenceBudget
} from './process-table-snapshot-reader'
import { psLocaleEnvironment } from './ps-locale-environment'
import { runPsInProcess } from '../darwin/libproc-process-table'

/** Keep cheap captures separate: without tty=/command= they parse differently and cannot serve strict evidence readers. Share coalescing/TTL policy. */
const cheapProcessTableReader = createProcessTableSnapshotReader<CheapProcessTableRow[]>({
  runPs: async () => {
    const startedAtMsByPid = new Map<number, number>()
    const options = {
      env: psLocaleEnvironment(),
      timeoutMs: PS_TIMEOUT_MS,
      maxOutputBytes: PS_MAX_BUFFER_BYTES,
      // Steady-state polls: their fallbacks wait behind interactive reads.
      background: true
    }
    const result =
      (await runPsInProcess(CHEAP_PS_ARGS, {
        ...options,
        onNativeRows: (nativeRows) => {
          for (const { pid, startSec, startUsec } of nativeRows) {
            if (startUsec !== undefined) {
              startedAtMsByPid.set(pid, startSec * 1000 + Math.floor(startUsec / 1000))
            }
          }
        }
      })) ?? (await runProcess({ program: 'ps', args: CHEAP_PS_ARGS, ...options }))
    // A ceiling hit is truncation, not absence: name it in the domain vocabulary.
    if (result.outputTruncated) {
      throw new ProcessTableCaptureError('capture_truncated')
    }
    if (result.timedOut) {
      throw new ProcessTableCaptureError('capture_timeout')
    }
    if (result.code !== 0) {
      throw new ProcessTableCaptureError(`ps_exit_${result.code ?? result.signal ?? 'unknown'}`)
    }
    const rows = parseCheapProcessTableRows(result.stdout)
    for (const row of rows) {
      row.startedAtMs = startedAtMsByPid.get(row.pid)
    }
    return rows
  },
  now: () => Date.now()
})

/** Bound stalled cheap reads so the full path can handle fallback instead of pinning a poll tick. */
export async function getCheapProcessTableSnapshot(): Promise<CheapProcessTableRow[]> {
  return withEvidenceBudget(cheapProcessTableReader.getSnapshot())
}
