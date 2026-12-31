import { splitImageReferences } from './native-chat-image-reference'
import { formatNativeChatFileReference } from '../input/composer/agent-image-paste'

/** Text-only requests keep inline image positions and include files without a chip. */
export function nativeChatTextWithAttachmentPaths(
  text: string,
  attachments: readonly { id?: string; path: string }[],
  separator = '\n'
): string {
  const paths = new Map<string, string>()
  for (const { id, path } of attachments) {
    if (id !== undefined) {
      paths.set(id, path)
    }
  }
  const referenced = new Set<string>()
  let prompt = ''
  let prevWasRef = false
  for (const part of splitImageReferences(text)) {
    if (typeof part === 'string') {
      if (prevWasRef && /^\S/.test(part)) {
        prompt += ' '
      }
      prompt += part
      prevWasRef = false
      continue
    }
    referenced.add(part.attachmentId)
    const path = paths.get(part.attachmentId)
    if (!path) {
      continue
    }
    if (/\S$/.test(prompt)) {
      prompt += ' '
    }
    prompt += formatNativeChatFileReference(path)
    prevWasRef = true
  }
  const remaining = attachments
    .filter(({ id }) => id === undefined || !referenced.has(id))
    .map(({ path }) => formatNativeChatFileReference(path))
  const head = prompt.trim() ? (remaining.length > 0 ? prompt.trimEnd() : prompt) : ''
  return [head, ...remaining].filter(Boolean).join(separator)
}
