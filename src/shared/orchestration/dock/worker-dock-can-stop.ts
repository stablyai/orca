import type { WorkerDockEntry } from './worker-dock'

/** Whether a dock row's Stop can run, from the row as it reads now. Rendering and sending share
 *  this rule, so an enabled Stop always sends. Activity the host can't verify does not block it:
 *  a ready or start-unknown worker is still stoppable while its feed is live. */
export function workerDockCanStop(row: {
  state: WorkerDockEntry['state']
  settlement?: string | null
  stoppable: boolean
  ownerActionsAvailable?: boolean
  retired?: boolean
}): boolean {
  const failed = row.state === 'failed' || row.state === 'unexpected'
  // An exited worker with an open dispatch has nothing to clear; Stop settles it.
  const exitedOpen = row.state === 'unexpected' && !row.settlement
  return (
    row.ownerActionsAvailable !== false &&
    !row.retired &&
    (!failed || exitedOpen) &&
    row.stoppable &&
    row.state !== 'saving' &&
    row.state !== 'stopping'
  )
}
