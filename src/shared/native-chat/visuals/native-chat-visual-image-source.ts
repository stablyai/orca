import { NATIVE_CHAT_VISUAL_IMAGE_EXTENSION } from './native-chat-visual-image-extension'

/** Apart from the 512 KiB page: per image, per page, and distinct images per page. */
export const NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES = 8 * 1024 * 1024
export const NATIVE_CHAT_VISUAL_IMAGES_MAX_BYTES = 16 * 1024 * 1024
export const NATIVE_CHAT_VISUAL_IMAGES_MAX_COUNT = 32

const SRC_MAX_LENGTH = 1024

// Segments never start with `.` or space (blocking `..` and hidden dirs); no `?` or leading `#` so `#icon.svg` stays a fragment while `C#/plot.png` works.
const RELATIVE_PATH = /^(?:\.\/)?[^\s./\\:#?][^/\\:?]*(?:\/[^\s./\\:?][^/\\:?]*)*$/
const HAS_PARENT_SEGMENT = /(?:^|[\\/])\.\.(?:$|[\\/])/
const ABSOLUTE_LOCAL_IMAGE = /^(?:file:\/\/|[A-Za-z]:[\\/]|\/(?!\/))/i

/** A local image path a page may name: absolute, `file:`, Windows drive, or relative inside the chat's folder. */
export function isLocalNativeChatVisualImagePath(path: string): boolean {
  const validShape = Boolean(path) && !path.includes('?') && !HAS_PARENT_SEGMENT.test(path)
  if (!validShape || !NATIVE_CHAT_VISUAL_IMAGE_EXTENSION.test(path)) {
    return false
  }
  return ABSOLUTE_LOCAL_IMAGE.test(path) || RELATIVE_PATH.test(path)
}

/** Strip trailing `?query` and/or `#fragment`, preserving literal `#` path segments like `C#/plot.png?v=1`. */
export function stripNativeChatVisualImageQuery(src: string): string {
  const q = src.indexOf('?')
  const base = q === -1 ? src : src.slice(0, q)
  if (base !== src && isLocalNativeChatVisualImagePath(base)) {
    return base
  }
  for (let cut = base.lastIndexOf('#'); cut > 0; cut = base.lastIndexOf('#', cut - 1)) {
    const candidate = base.slice(0, cut)
    if (isLocalNativeChatVisualImagePath(candidate)) {
      return candidate
    }
  }
  return base
}

export function isNativeChatVisualImageSrc(src: string): boolean {
  if (!src || src.length > SRC_MAX_LENGTH) {
    return false
  }
  return (
    isLocalNativeChatVisualImagePath(src) ||
    isLocalNativeChatVisualImagePath(stripNativeChatVisualImageQuery(src))
  )
}
