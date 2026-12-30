import { IMAGE_AND_PDF_PREVIEW_MIME_TYPES } from '../file-preview/file-preview-kind'
import { FONT_FILE_MIME_TYPES } from '../file-preview/font-file-extensions'
import { MEDIA_FILE_MIME_TYPES } from '../file-preview/media-mime-types'

const DOC_PREVIEW_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  ...IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  ...FONT_FILE_MIME_TYPES,
  ...MEDIA_FILE_MIME_TYPES
}

export function docPreviewContentType(relativePath: string): string {
  const extensionStart = relativePath.lastIndexOf('.')
  return (
    DOC_PREVIEW_CONTENT_TYPES[
      extensionStart > relativePath.lastIndexOf('/') + 1
        ? relativePath.slice(extensionStart).toLowerCase()
        : ''
    ] ?? 'application/octet-stream'
  )
}
