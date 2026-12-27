import {
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '../../../native-chat/attachments/native-chat-text-attachment-references'

// Naming CLIs can expand @ paths even with tools disabled.
export function namingMessageText(text: string): string {
  let result = ''
  for (const part of nativeChatTextAttachmentParts(text, true, () => true)) {
    if (!part.path || !/[\\/]/.test(part.path)) {
      result += part.text
    } else if (!isAbsoluteChatPath(part.path) && !/^(?:file:|~\/)/i.test(part.path)) {
      result += part.path
    } else {
      // A status preview can end inside a quoted path containing spaces.
      const quote = part.text[1]
      if ((quote === '"' || quote === "'") && !part.text.endsWith(quote)) {
        break
      }
    }
  }
  return result.trim()
}
