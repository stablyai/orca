import { chatPromptTextWithoutAttachments } from '../../../native-chat/attachments/chat-attachment-tokens'

export function namingMessageText(text: string): string {
  return chatPromptTextWithoutAttachments(text, 'naming').trim()
}
