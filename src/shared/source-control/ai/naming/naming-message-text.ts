import {
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '../../../native-chat/attachments/native-chat-text-attachment-references'

// Naming CLIs can expand @ references even with tools disabled. Keep relative file names as text.
export function namingMessageText(text: string): string {
  if (!text.includes('@')) {
    return text.trim()
  }
  const parts = nativeChatTextAttachmentParts(
    text,
    true,
    (path) => isAbsoluteChatPath(path) || /^(?:file:|~\/)/i.test(path)
  )
  let result = ''
  for (const part of parts) {
    if (part.path === undefined) {
      result += part.text
      continue
    }
    const quote = part.text[1]
    // A bounded status preview can end inside a quoted path containing spaces.
    if ((quote === '"' || quote === "'") && !part.text.endsWith(quote)) {
      break
    }
  }
  return result.replaceAll('@', '').trim()
}
