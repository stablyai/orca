// The worker workspaces an agent's status counts for whoever views it: their own work alone. The host
// names the rest (`bots.chats.own` `othersWorkers`, by each Run's stamp); lists show every worker, and
// only counts, spinners, attention and usage-limit marks read this.
import { workspaceKeyOfRow } from '../workspace/identity/workspace-scope'

/** `others`: the host's workspace keys of other people's workers; none before the read, from an
 *  older host, or for a worker newer than the read, which count as before. */
export function botStatusWorkers<W>(
  workers: readonly W[],
  idOf: (worker: W) => string,
  others: readonly string[] | undefined
): readonly W[] {
  if (!others?.length) {
    return workers
  }
  const theirs = new Set(others)
  return workers.filter((worker) => !theirs.has(workspaceKeyOfRow(idOf(worker))))
}
