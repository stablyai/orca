import { realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isPathInsideOrEqual } from '../file-access/cross-platform-path'

export type DocPreviewFileTarget = {
  boundaryPath: string
  /** TaskFolder project whose files Orca links into `boundaryPath`; its own root is never granted. */
  linkedProjectPath?: string
  /** Folders the user added to the TaskFolder, and where Orca linked each one. */
  linkedCompanions?: readonly { linkPath: string; sourcePath: string }[]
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
  const { boundaryPath, linkedProjectPath, linkedCompanions = [], entryPath, targetPath } = request
  const links = [
    ...(linkedProjectPath ? [{ linkPath: boundaryPath, sourcePath: linkedProjectPath }] : []),
    ...linkedCompanions
  ]
  if (links.length === 0) {
    return null
  }
  const registeredPaths = links.map(({ linkPath, sourcePath }) =>
    resolve(sourcePath, relative(linkPath, entryPath))
  )
  const [boundary, entry, entryFolder, target, sources, registeredEntries, registeredFolders] =
    await Promise.all([
      realpath(boundaryPath),
      realpath(entryPath),
      realpath(dirname(entryPath)),
      realpath(targetPath),
      Promise.all(links.map(({ sourcePath }) => canonicalOrNull(sourcePath))),
      Promise.all(registeredPaths.map(canonicalOrNull)),
      Promise.all(registeredPaths.map((path) => canonicalOrNull(dirname(path))))
    ])
  // Terminal previews send each resource as its own entry, so only a document may authorize itself.
  if (
    !isDocPreviewHtmlPath(entryPath) ||
    !isDocPreviewHtmlPath(entry) ||
    isInsideCanonicalRoot(boundary, entry)
  ) {
    return null
  }
  const isFileLink = isInsideCanonicalRoot(boundary, entryFolder)
  // The folder is matched too: a link swapped mid-check, or to a folder aliasing the document, must not grant it.
  const isRegisteredEntry = sources.some(
    (source, index) =>
      source !== null &&
      isInsideCanonicalRoot(links[index].linkPath, entryPath) &&
      isInsideCanonicalRoot(source, entry) &&
      registeredEntries[index] === entry &&
      (isFileLink || registeredFolders[index] === entryFolder)
  )
  // Terminal previews also send an approved folder as the entry, and its name can end in .html.
  if (!isRegisteredEntry || !(await stat(entry)).isFile()) {
    return null
  }
  if (target === entry) {
    return target
  }

  // A folder link moves the whole folder; a per-file link moves only the document.
  const realFolder = isFileLink ? dirname(entry) : entryFolder
  const fromRealFolder = (path: string): Promise<string | null> =>
    canonicalOrNull(resolve(realFolder, relative(dirname(entryPath), path)))
  const [targetFromRealFolder, ...folders] = await Promise.all([
    fromRealFolder(targetPath),
    ...(request.implicitRootPath === null ? [] : [fromRealFolder(request.implicitRootPath)]),
    ...request.authorizedRootPaths.map(fromRealFolder)
  ])
  const project = linkedProjectPath ? sources[0] : null
  const isGranted = folders.some(
    (folder) =>
      folder !== null &&
      sources.some((source) => source !== null && isInsideCanonicalRoot(source, folder)) &&
      isInsideCanonicalRoot(folder, target) &&
      // The project root holds secrets such as .env that the prompt, naming the TaskFolder, does not show.
      (project === null || !isInsideCanonicalRoot(folder, project))
  )
  return targetFromRealFolder === target && isGranted ? target : null
}
