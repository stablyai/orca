import type { SearchFileResult, SearchResult } from './code-search-types'
import { remoteRpcResultExceedsContentBudget } from '../remote-runtime/rpc/remote-rpc-content-budget'

/**
 * Keep complete matches in search order, even when a single file exceeds the remote reply cap.
 * Local callers leave `maxBytes` undefined.
 */
export function limitSearchResultToContentBudget(
  result: SearchResult,
  maxBytes: number | undefined
): SearchResult {
  if (maxBytes === undefined || !remoteRpcResultExceedsContentBudget(result, maxBytes)) {
    return result
  }
  const files: SearchFileResult[] = []
  // `{"files":[],"totalMatches":N,"truncated":true}` with room for any count.
  let bytes = 64
  for (const file of result.files) {
    bytes += Buffer.byteLength(JSON.stringify({ ...file, matches: [] })) + 1
    if (bytes > maxBytes) {
      break
    }
    let count = 0
    for (const match of file.matches) {
      bytes += Buffer.byteLength(JSON.stringify(match)) + (count === 0 ? 0 : 1)
      if (bytes > maxBytes) {
        break
      }
      count++
    }
    if (count < file.matches.length) {
      if (count > 0) {
        // The original count already reserves enough digits for any prefix.
        const matchCount = file.matchCount === undefined ? undefined : count
        files.push({ ...file, matches: file.matches.slice(0, count), matchCount })
      }
      break
    }
    files.push(file)
  }
  const totalMatches = files.reduce(
    (sum, file) => sum + (file.matchCount ?? file.matches.length),
    0
  )
  return { files, totalMatches, truncated: true }
}
