/** Whether a conversation is a Feishu/Lark direct message with the bot. A DM runs in the bot's Chat
 *  (`bot-chat`); a group thread runs in the bot's own home (`bot`), so this reads DM only. */
export function isLarkDm(conversation: {
  source: string
  bot?: { kind: 'bot' | 'bot-chat' }
}): boolean {
  return conversation.source === 'lark' && conversation.bot?.kind === 'bot-chat'
}

/** Whether a conversation is the owner's Feishu/Lark DM, not merely a DM: the opener the connector
 *  stamped from its owner gate must say the owner began this direct message. A member's DM (or a link
 *  with no opener) is not the owner's, so a mirrored turn never posts there. */
export function isLarkOwnerDm(conversation: {
  source: string
  bot?: { kind: 'bot' | 'bot-chat' }
  opener?: { role: 'owner' | 'member'; dm?: true }
}): boolean {
  return (
    isLarkDm(conversation) &&
    conversation.opener?.dm === true &&
    conversation.opener?.role === 'owner'
  )
}
