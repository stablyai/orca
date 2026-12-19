import { resolveInWorkspace } from './perforce-arguments'
import { normalizeForCompare } from './perforce-discovered-clients'
import { escapeP4FileArg, runP4 } from './p4-command'
import { parseTaggedOutput } from './p4-tagged-output'

/**
 * Of `filePaths` (relative to `cwd`), those this client now has synced or opened. A file the panel
 * last saw as new may since have been synced or opened, and deleting it then is not a discard.
 */
export async function filesNowTracked(
  cwd: string,
  filePaths: readonly string[]
): Promise<string[]> {
  if (filePaths.length === 0) {
    return []
  }
  const result = await runP4(
    ['-ztag', 'fstat', '-T', 'clientFile,haveRev,action', ...filePaths.map(escapeP4FileArg)],
    { cwd }
  )
  // Why not the exit code: untracked files are reported as "no such file(s)" warnings; only records name tracked ones.
  const tracked = new Set(
    parseTaggedOutput(result.stdout)
      .filter((record) => record.clientFile && (record.haveRev || record.action))
      .map((record) => normalizeForCompare(record.clientFile))
  )
  return filePaths.filter((path) => tracked.has(normalizeForCompare(resolveInWorkspace(cwd, path))))
}
