/** Largest audio or video file that plays inside a chat or on a phone. */
export const MEDIA_PREVIEW_MAX_BYTES = 256 * 1024 * 1024

export const MEDIA_FILE_MIME_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg',
  '.weba': 'audio/webm',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm'
}

// Chromium/Android WebViews reject video/quicktime blobs even when a .mov carries H.264/AAC.
export function playableBrowserMediaMimeType(mimeType: string): string {
  if (mimeType !== 'video/quicktime' || typeof document === 'undefined') {
    return mimeType
  }
  const probe = document.createElement('video')
  if (typeof probe.canPlayType !== 'function') {
    return mimeType
  }
  return probe.canPlayType('video/quicktime') === '' && probe.canPlayType('video/mp4') !== ''
    ? 'video/mp4'
    : mimeType
}
