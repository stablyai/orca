import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { isWslUncPath } from '../../file-access/wsl-paths'
import {
  filePreviewForPath,
  isRasterImagePath,
  streamsPreviewByRange
} from '../../file-preview/file-preview-kind'
import { routeNativeChatHref } from '../file-access/native-chat-href-routing'
import type { NativeChatBlock } from '../native-chat-types'
import type { NativeChatToolMetadata } from '../tools/native-chat-tool-identity'

export type NativeChatOutputFiles = Pick<
  NativeChatToolMetadata,
  'outputImagePaths' | 'outputMediaPaths'
>

/** The tool name on the row `orca chat show` writes. */
export const NATIVE_CHAT_SHOWN_FILE_TOOL = 'Show in chat'

/** Whether a chat draws this host file as a picture or a player; null for relative paths and network shares. */
export function nativeChatOutputFileKind(path: string): 'image' | 'media' | null {
  if (!isRuntimePathAbsolute(path) || (/^[\\/]{2}/.test(path) && !isWslUncPath(path))) {
    return null
  }
  if (isRasterImagePath(path)) {
    return 'image'
  }
  return streamsPreviewByRange(filePreviewForPath(path)) ? 'media' : null
}

/** The path a tool's `file:` link names, when a chat can draw that file. */
export function nativeChatOutputFileLinkPath(uri: string): string | null {
  const route = /^file:/i.test(uri) ? routeNativeChatHref(uri) : null
  return route?.kind === 'file' && nativeChatOutputFileKind(route.pathText) ? route.pathText : null
}

/** Tool-call fields for files a chat draws; other paths are left out. */
export function nativeChatOutputFiles(paths: readonly string[]): NativeChatOutputFiles {
  const ofKind = (kind: 'image' | 'media'): string[] => [
    ...new Set(paths.filter((path) => nativeChatOutputFileKind(path) === kind))
  ]
  const images = ofKind('image')
  const media = ofKind('media')
  return {
    ...(images.length > 0 ? { outputImagePaths: images } : {}),
    ...(media.length > 0 ? { outputMediaPaths: media } : {})
  }
}

/** The file fields a saved call holds, for an update that omits them. */
export function heldNativeChatOutputFiles(
  call: NativeChatOutputFiles | undefined
): NativeChatOutputFiles {
  return {
    ...(call?.outputImagePaths ? { outputImagePaths: call.outputImagePaths } : {}),
    ...(call?.outputMediaPaths ? { outputMediaPaths: call.outputMediaPaths } : {})
  }
}

/** A call whose result the person watches or works in, so it stays out when its turn folds. */
export function nativeChatCallOutlivesTurn(block: NativeChatBlock): boolean {
  return (
    block.type === 'tool-call' &&
    (block.mcpApp !== undefined || block.name === NATIVE_CHAT_SHOWN_FILE_TOOL)
  )
}
