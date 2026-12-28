import { emulatorCodedMessage, type EmulatorCodedMessage } from './emulator-failure-copy'

/** Where a dropped file ended up on the device. */
export type EmulatorAddedFile = {
  kind: 'app' | 'photos' | 'files'
  /** The name it was saved under; a copy suffix keeps an existing file. */
  name?: string
}

// App packages neither emulator can install; saving them as documents would look like success.
const UNINSTALLABLE_EXTENSIONS = ['.ipa', '.aab', '.apks', '.xapk']

export function lowerCaseExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot).toLowerCase() : ''
}

/** Why no device takes this file, or null. */
export function droppedFileRefusal(
  fileName: string,
  isDirectory: boolean
): EmulatorCodedMessage | null {
  const extension = lowerCaseExtension(fileName)
  if (isDirectory) {
    return extension === '.app' ? null : emulatorCodedMessage('foldersUnsupported')
  }
  return UNINSTALLABLE_EXTENSIONS.includes(extension)
    ? emulatorCodedMessage('uninstallableFile', { extension })
    : null
}
