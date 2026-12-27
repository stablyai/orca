import { chatPromptTextWithoutAttachments } from '../../../native-chat/attachments/native-chat-text-attachment-references'

export function namingMessageText(text: string): string {
  return chatPromptTextWithoutAttachments(text, true).trim()
}
