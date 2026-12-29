import type {
  BrowserPage,
  BrowserPageConversionOrigin,
  BrowserPageDocLocation,
  BrowserWorkspace
} from './browser-workspace-types'
import { relativePathInsideRoot, resolveRuntimePath } from '../../file-access/cross-platform-path'

/** Compare fields: mirrors rebuild object identity on every page update, which would otherwise republish unchanged workspace tabs. */
export function browserPageDocLocationsEqual(
  left: BrowserPageDocLocation | null,
  right: BrowserPageDocLocation | null
): boolean {
  if (left === null || right === null) {
    return left === right
  }
  return left.worktreeId === right.worktreeId && left.filePath === right.filePath
}

export function remapBrowserPageDocLocation(
  location: BrowserPageDocLocation,
  oldWorktreeId: string,
  newWorktreeId: string,
  oldWorktreePath?: string,
  newWorktreePath?: string
): BrowserPageDocLocation {
  if (location.worktreeId !== oldWorktreeId) {
    return location
  }
  const relativePath =
    oldWorktreePath && newWorktreePath
      ? relativePathInsideRoot(oldWorktreePath, location.filePath)
      : null
  return {
    ...location,
    worktreeId: newWorktreeId,
    ...(relativePath !== null && newWorktreePath
      ? { filePath: resolveRuntimePath(newWorktreePath, relativePath) }
      : {})
  }
}

function remapBrowserConversionOrigin(
  origin: BrowserPageConversionOrigin | null | undefined,
  oldId: string,
  newId: string,
  oldPath?: string,
  newPath?: string
): BrowserPageConversionOrigin | null | undefined {
  if (origin?.kind !== 'workspace-doc' || origin.docLocation.worktreeId !== oldId) {
    return origin
  }
  return {
    ...origin,
    docLocation: remapBrowserPageDocLocation(origin.docLocation, oldId, newId, oldPath, newPath)
  }
}

export function browserWorktreeRefMatches(
  value: BrowserPage | BrowserWorkspace,
  worktreeId: string
): boolean {
  const from = 'convertedFrom' in value ? value.convertedFrom : undefined
  const to = 'convertedTo' in value ? value.convertedTo : undefined
  return (
    value.worktreeId === worktreeId ||
    value.docLocation?.worktreeId === worktreeId ||
    (from?.kind === 'workspace-doc' && from.docLocation.worktreeId === worktreeId) ||
    (to?.kind === 'workspace-doc' && to.docLocation.worktreeId === worktreeId)
  )
}

/** Remap worktreeId, docLocation, and conversion history origins on a browser workspace or page. */
export function remapBrowserWorktreeRef<T extends BrowserPage | BrowserWorkspace>(
  value: T,
  oldId: string,
  newId: string,
  oldPath?: string,
  newPath?: string
): T {
  if (!browserWorktreeRefMatches(value, oldId)) {
    return value
  }
  const docLocation = value.docLocation
    ? remapBrowserPageDocLocation(value.docLocation, oldId, newId, oldPath, newPath)
    : value.docLocation
  return {
    ...value,
    ...(value.worktreeId === oldId ? { worktreeId: newId } : {}),
    ...(docLocation !== value.docLocation ? { docLocation } : {}),
    ...('convertedFrom' in value
      ? {
          convertedFrom: remapBrowserConversionOrigin(
            value.convertedFrom,
            oldId,
            newId,
            oldPath,
            newPath
          )
        }
      : {}),
    ...('convertedTo' in value
      ? {
          convertedTo: remapBrowserConversionOrigin(
            value.convertedTo,
            oldId,
            newId,
            oldPath,
            newPath
          )
        }
      : {})
  }
}
