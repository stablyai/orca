import {
  filePreviewExtension,
  filePreviewForPath,
  type FilePreviewKind
} from '../../file-preview/file-preview-kind'
import { hasBinaryFileExtension } from '../../file-preview/binary-file-extensions'
import { isAgentConvertibleImagePath } from '../input/composer/agent-inline-image-types'

const MARKDOWN_ATTACHMENT_EXTENSIONS = new Set(['.md', '.mdx', '.markdown'])

/** `none`: a file no chat viewer can show (archives, Office, HEIC kept as a file); it can still be saved. */
export type NativeChatAttachmentPreviewKind = FilePreviewKind | 'csv' | 'markdown' | 'text' | 'none'

export function nativeChatAttachmentPreviewKind(path: string): NativeChatAttachmentPreviewKind {
  const preview = filePreviewForPath(path)
  if (preview) {
    return preview.kind
  }
  const extension = filePreviewExtension(path)
  if (extension === '.csv' || extension === '.tsv') {
    return 'csv'
  }
  if (MARKDOWN_ATTACHMENT_EXTENSIONS.has(extension)) {
    return 'markdown'
  }
  return hasBinaryFileExtension(path) || isAgentConvertibleImagePath(path) ? 'none' : 'text'
}
