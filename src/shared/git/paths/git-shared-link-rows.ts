/**
 * Git lists a shared link as one row on POSIX, but Git for Windows walks a junction as a directory
 * and lists `<link>/<file>` (or `<link>/`), so a row belongs to a link when it is the link or inside it.
 */
export function isAtOrInsideLink(gitPath: string, links: readonly string[]): boolean {
  return findContainingLink(gitPath, links) !== undefined
}

export function findContainingLink(gitPath: string, links: readonly string[]): string | undefined {
  return links.find(
    (link) => gitPath === link || (gitPath.startsWith(link) && gitPath[link.length] === '/')
  )
}
