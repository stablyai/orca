import { insertBoundedFilenameSuffix } from '../file-names/bounded-filename-suffix'

/** The nth copy's name: name copy.ext, then name copy 2.ext. Dotfiles retain their whole stem. */
export function copyNameCandidate(originalName: string, copy: number): string {
  const dotIndex = originalName.lastIndexOf('.')
  const suffix = copy <= 1 ? ' copy' : ` copy ${copy}`
  return insertBoundedFilenameSuffix(
    originalName,
    dotIndex > 0 ? dotIndex : originalName.length,
    suffix
  )
}

/** Choose the first free sibling: name.ext, name copy.ext, name copy 2.ext. */
export async function deconflictCopyName(
  originalName: string,
  isTaken: (name: string) => Promise<boolean>
): Promise<string> {
  if (!(await isTaken(originalName))) {
    return originalName
  }
  let counter = 1
  while (counter < 10000) {
    const candidate = copyNameCandidate(originalName, counter)
    if (!(await isTaken(candidate))) {
      return candidate
    }
    counter += 1
  }
  throw new Error(
    `Could not generate a unique name for '${originalName}' after ${counter} attempts`
  )
}
