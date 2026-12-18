import { detectLanguage } from '../editor-language/editor-language-detect'
import type { DiffComment, DiffCommentSource } from './diff-comment-types'

export function getDiffCommentSource(
  note: Pick<DiffComment, 'source' | 'filePath'>
): DiffCommentSource {
  // Older hosts and phones already treat 'markdown' as a note made outside a diff.
  return note.source === 'markdown' && detectLanguage(note.filePath) !== 'markdown'
    ? 'file'
    : (note.source ?? 'diff')
}
