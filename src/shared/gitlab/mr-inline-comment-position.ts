import { patchCoordinates } from '@mattbusel/throng-review/coordinates'

// GitLab matches a diff note on both coordinates, so an unchanged line needs its old number too.
export function getGitLabContextLineOldNumber(
  diff: string | undefined,
  line: number
): number | undefined {
  for (const row of patchCoordinates(diff ?? '')) {
    if (row.newLine === line) {
      return row.oldLine ?? undefined
    }
  }
  return undefined
}
