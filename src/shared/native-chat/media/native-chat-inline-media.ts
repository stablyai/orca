import { isWslUncPath } from '../../file-access/wsl-paths'
import { filePreviewForPath, streamsPreviewByRange } from '../../file-preview/file-preview-kind'
import { routeNativeChatHref } from '../file-access/native-chat-href-routing'

const NETWORK_PATH_PATTERN = /^[\\/]{2}/

/** The host audio or video file a chat destination names; null for web URLs and network shares. */
export function nativeChatMediaPath(href: string | null | undefined): string | null {
  const route = routeNativeChatHref(href)
  return route.kind === 'file' &&
    (!NETWORK_PATH_PATTERN.test(route.pathText) || isWslUncPath(route.pathText)) &&
    streamsPreviewByRange(filePreviewForPath(route.pathText))
    ? route.pathText
    : null
}
