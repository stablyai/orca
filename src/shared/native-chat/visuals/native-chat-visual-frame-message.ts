/** Messages a visual's sandboxed shell posts to the host; everything from the frame is untrusted. */

export const NATIVE_CHAT_VISUAL_SIZE_TYPE = 'orca-visual-size'
export const NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE = 'orca-visual-open-link'
export const NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE = 'orca-visual-reader-scroll'
export const NATIVE_CHAT_VISUAL_ZOOM_TYPE = 'orca-visual-zoom'
const MAX_LINK_LENGTH = 2048

export type NativeChatVisualFrameMessage =
  | { kind: 'size'; height: number }
  | { kind: 'open-link'; url: string }
  /** Forwarded input; the host checks whether the transcript actually moved. */
  | { kind: 'reader-scroll'; input: 'wheel'; deltaY: number }
  | { kind: 'reader-scroll'; input: 'touch' }
  | { kind: 'reader-scroll'; input: 'press' }
  /** Ctrl+wheel or pinch at a point in the frame's viewport (unscaled CSS px, excluding the page's own scroll). */
  | { kind: 'zoom'; deltaY: number; deltaMode: number; x: number; y: number }

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A message from a visual's shell, validated; null for anything else. */
export function readNativeChatVisualFrameMessage(
  data: unknown,
  channel: string
): NativeChatVisualFrameMessage | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  if (!('channel' in data) || data.channel !== channel || !('type' in data)) {
    return null
  }
  if (data.type === NATIVE_CHAT_VISUAL_SIZE_TYPE) {
    const height = 'height' in data ? data.height : undefined
    return typeof height === 'number' && Number.isFinite(height) && height > 0
      ? { kind: 'size', height }
      : null
  }
  if (data.type === NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE) {
    const input = 'input' in data ? data.input : undefined
    if (input === 'touch' || input === 'press') {
      return { kind: 'reader-scroll', input }
    }
    const deltaY = 'deltaY' in data ? data.deltaY : undefined
    return input === 'wheel' &&
      typeof deltaY === 'number' &&
      Number.isFinite(deltaY) &&
      deltaY !== 0
      ? { kind: 'reader-scroll', input, deltaY }
      : null
  }
  if (data.type === NATIVE_CHAT_VISUAL_ZOOM_TYPE) {
    const deltaY = 'deltaY' in data ? data.deltaY : undefined
    const deltaMode = 'deltaMode' in data ? data.deltaMode : undefined
    const x = 'x' in data ? data.x : undefined
    const y = 'y' in data ? data.y : undefined
    return isFiniteNumber(deltaY) &&
      deltaY !== 0 &&
      (deltaMode === 0 || deltaMode === 1 || deltaMode === 2) &&
      isFiniteNumber(x) &&
      isFiniteNumber(y)
      ? { kind: 'zoom', deltaY, deltaMode, x, y }
      : null
  }
  if (data.type === NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE) {
    const url = 'url' in data ? data.url : undefined
    if (typeof url !== 'string' || url.length > MAX_LINK_LENGTH) {
      return null
    }
    try {
      const parsed = new URL(url)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
        ? { kind: 'open-link', url: parsed.href }
        : null
    } catch {
      return null
    }
  }
  return null
}

/** The ping id a visual's shell answered on `channel`, or null for anything else. */
