import { englishTranslate, type CopyTranslate } from '../../i18n/english-translate'

/** Reasons are GitHub's `minimizedReason` values; one this build does not know reads as plain hidden. */
export function hiddenCommentLabel(
  hiddenReason: string,
  author: string,
  t: CopyTranslate = englishTranslate
): string {
  switch (hiddenReason) {
    case 'abuse':
      return t('github.hiddenComment.abuse', 'Comment by {{author}} marked as abuse', { author })
    case 'duplicate':
      return t('github.hiddenComment.duplicate', 'Comment by {{author}} marked as duplicate', {
        author
      })
    case 'low-quality':
      return t('github.hiddenComment.lowQuality', 'Comment by {{author}} marked as low quality', {
        author
      })
    case 'off-topic':
      return t('github.hiddenComment.offTopic', 'Comment by {{author}} marked as off-topic', {
        author
      })
    case 'outdated':
      return t('github.hiddenComment.outdated', 'Comment by {{author}} marked as outdated', {
        author
      })
    case 'resolved':
      return t('github.hiddenComment.resolved', 'Comment by {{author}} marked as resolved', {
        author
      })
    case 'spam':
      return t('github.hiddenComment.spam', 'Comment by {{author}} marked as spam', { author })
    default:
      return t('github.hiddenComment.hidden', 'Hidden comment by {{author}}', { author })
  }
}
