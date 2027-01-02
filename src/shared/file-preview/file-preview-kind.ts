import { IMAGE_FILE_MIME_TYPES } from './image-mime-types'
import { MEDIA_FILE_MIME_TYPES } from './media-mime-types'
import { isKnownRasterImageMimeType } from './raster-image-preview-limits'

export type FilePreviewKind = 'image' | 'pdf' | 'audio' | 'video'
export type FilePreview = { kind: FilePreviewKind; mimeType: string }

/** Images and PDFs, which local reads, `files.readPreview` and git blobs send whole. */
export const IMAGE_AND_PDF_PREVIEW_MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ...IMAGE_FILE_MIME_TYPES,
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf'
})

/** The extension as `.ext`, lower-cased; a bare dotfile such as `.mp4` has none. */
export function filePreviewExtension(filePath: string): string {
  const name = filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

/** Which viewer opens a file; null means it has no preview and opens as text or as "binary". */
export function filePreviewForPath(filePath: string): FilePreview | null {
  const extension = filePreviewExtension(filePath)
  const document = IMAGE_AND_PDF_PREVIEW_MIME_TYPES[extension]
  if (document) {
    return { kind: document === 'application/pdf' ? 'pdf' : 'image', mimeType: document }
  }
  const media = MEDIA_FILE_MIME_TYPES[extension]
  if (media) {
    return { kind: media.startsWith('audio/') ? 'audio' : 'video', mimeType: media }
  }
  return null
}

/** Images an image element without an SVG engine (React Native's) can draw. */
export function isRasterImagePath(filePath: string): boolean {
  const preview = filePreviewForPath(filePath)
  return preview?.kind === 'image' && isKnownRasterImageMimeType(preview.mimeType)
}

/** Cached LFS previews accept raster images and PDF documents, not SVG. */
export function isRasterImageOrPdfPath(filePath: string): boolean {
  return isRasterImagePath(filePath) || filePreviewForPath(filePath)?.kind === 'pdf'
}

/** Audio and video always stream by range; their players can't take base64. */
export function streamsPreviewByRange(preview: FilePreview | null): boolean {
  return preview?.kind === 'audio' || preview?.kind === 'video'
}

/** Images and PDFs read a URL when their viewer asks, and base64 elsewhere (diffs, the web client). */
export function isDocumentPreview(preview: FilePreview | null): boolean {
  return preview?.kind === 'image' || preview?.kind === 'pdf'
}

/** TIFF is previewed but no image element draws it: the viewer decodes base64, so no media URL is minted. */
export function isTiffPreview(preview: FilePreview | null): boolean {
  return preview?.mimeType === 'image/tiff'
}

/** Images chat can draw as an image element; TIFF is only decoded by the file viewer. */
export function isChatImagePreview(preview: FilePreview | null): boolean {
  return preview?.kind === 'image' && !isTiffPreview(preview)
}
