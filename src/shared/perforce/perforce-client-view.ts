/** Windows clients map files across drives with `Root: null`, which names no folder to be inside. */
export function isNullClientRoot(root: string | null | undefined): boolean {
  return root?.trim().toLowerCase() === 'null'
}

/**
 * Whether `p4 -ztag where <dir>\...` output maps any of the folder into the client's view. An
 * excluding view line prints `... unmap` before its own `depotFile`, so records are split by hand.
 */
export function whereMapsFolder(stdout: string): boolean {
  let unmap = false
  for (const line of stdout.split(/\r?\n/)) {
    if (line === '... unmap' || line.startsWith('... unmap ')) {
      unmap = true
    } else if (line.startsWith('... depotFile ')) {
      if (!unmap) {
        return true
      }
      unmap = false
    }
  }
  return false
}
