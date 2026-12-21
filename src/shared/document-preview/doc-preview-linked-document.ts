import { realpath } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isPathInsideOrEqual } from '../file-access/cross-platform-path'

export type DocPreviewFileTarget = {
  boundaryPath: string
  /** TaskFolder project whose files Orca links into `boundaryPath`; its own root is never granted. */
  linkedProjectPath?: string
  /** Folders the user added to the TaskFolder, linked into `boundaryPath`. */
  linkedCompanionPaths?: readonly string[]
  entryPath: string
  implicitRootPath: string | null
  authorizedRootPaths: string[]
  targetPath: string
}

export function isDocPreviewHtmlPath(filePath: string): boolean {
  const extension = extname(filePath).toLowerCase()
  return extension === '.html' || extension === '.htm'
}

// isPathInsideOrEqual folds NFC/NFD, which can name different directories on Linux; relative() stays byte-exact there.
function isInsideCanonicalRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return (
    isPathInsideOrEqual(root, candidate) &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  )
}

function canonicalOrNull(path: string): Promise<string | null> {
  return realpath(path).catch(() => null)
}

/**
 * Authorizes reads for an HTML document that a TaskFolder links from its project or a companion, as if the
 * document were opened where it really lives: relative paths must reach the same file from there.
 */
export async function resolveLinkedDocPreviewTarget(
  request: DocPreviewFileTarget
): Promise<string | null> {
  const { linkedProjectPath, linkedCompanionPaths = [], entryPath, targetPath } = request
  if (!linkedProjectPath && linkedCompanionPaths.length === 0) {
    return null
  }
  const [boundary, entry, entryFolder, target, project, ...companions] = await Promise.all([
    realpath(request.boundaryPath),
    realpath(entryPath),
    realpath(dirname(entryPath)),
    realpath(targetPath),
    linkedProjectPath ? canonicalOrNull(linkedProjectPath) : null,
    ...linkedCompanionPaths.map(canonicalOrNull)
  ])
  // Terminal previews send each resource as its own entry, so only a document may authorize itself.
  if (
    !isDocPreviewHtmlPath(entryPath) ||
    !isDocPreviewHtmlPath(entry) ||
    isInsideCanonicalRoot(boundary, entry)
  ) {
    return null
  }
  // A folder link moves the whole folder; a per-file link moves only the document.
  const realFolder = isInsideCanonicalRoot(boundary, entryFolder) ? dirname(entry) : entryFolder
  const fromRealFolder = (path: string): Promise<string | null> =>
    canonicalOrNull(resolve(realFolder, relative(dirname(entryPath), path)))
  const [targetFromRealFolder, ...folders] = await Promise.all([
    fromRealFolder(targetPath),
    ...(request.implicitRootPath === null ? [] : [fromRealFolder(request.implicitRootPath)]),
    ...request.authorizedRootPaths.map(fromRealFolder)
  ])

  const isAuthorizedIn = (root: string | null): boolean => {
    if (root === null || !isInsideCanonicalRoot(root, entry)) {
      return false
    }
    if (target === entry) {
      return true
    }
    return (
      targetFromRealFolder === target &&
      folders.some(
        (folder) =>
          folder !== null &&
          isInsideCanonicalRoot(root, folder) &&
          isInsideCanonicalRoot(folder, target) &&
          // The project root holds secrets such as .env that the prompt, naming the TaskFolder, does not show.
          (project === null || !isInsideCanonicalRoot(folder, project))
      )
    )
  }
  return [project, ...companions].some(isAuthorizedIn) ? target : null
}
