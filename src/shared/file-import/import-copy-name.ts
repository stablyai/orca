import { insertBoundedFilenameSuffix } from '../file-names/bounded-filename-suffix'

type CopyNameOptions = { isDirectory?: boolean }

// macOS and Xcode read these folders' type from their extension.
const TYPED_FOLDER_EXTENSIONS = new Set([
  'app',
  'appiconset',
  'bundle',
  'colorset',
  'docc',
  'dsym',
  'framework',
  'icon',
  'iconset',
  'imageset',
  'lproj',
  'mlpackage',
  'playground',
  'rtfd',
  'scnassets',
  'swiftpm',
  'symbolset',
  'xcarchive',
  'xcassets',
  'xcdatamodel',
  'xcdatamodeld',
  'xcframework',
  'xcodeproj',
  'xcresult',
  'xctest',
  'xcworkspace'
])

/** The nth copy's name: name copy.ext, then name copy 2.ext. Dotfiles and folders without a typed extension keep their whole name as the stem. */
export function copyNameCandidate(
  originalName: string,
  copy: number,
  { isDirectory = false }: CopyNameOptions = {}
): string {
  const dotIndex = originalName.lastIndexOf('.')
  const hasExtension =
    dotIndex > 0 &&
    (!isDirectory || TYPED_FOLDER_EXTENSIONS.has(originalName.slice(dotIndex + 1).toLowerCase()))
  const suffix = copy <= 1 ? ' copy' : ` copy ${copy}`
  return insertBoundedFilenameSuffix(
    originalName,
    hasExtension ? dotIndex : originalName.length,
    suffix
  )
}

/** Choose the first free sibling: name.ext, name copy.ext, name copy 2.ext. */
export async function deconflictCopyName(
  originalName: string,
  isTaken: (name: string) => Promise<boolean>,
  options: CopyNameOptions = {}
): Promise<string> {
  if (!(await isTaken(originalName))) {
    return originalName
  }
  let counter = 1
  while (counter < 10000) {
    const candidate = copyNameCandidate(originalName, counter, options)
    if (!(await isTaken(candidate))) {
      return candidate
    }
    counter += 1
  }
  throw new Error(
    `Could not generate a unique name for '${originalName}' after ${counter} attempts`
  )
}
