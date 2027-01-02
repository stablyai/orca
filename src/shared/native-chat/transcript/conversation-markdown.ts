export type ConversationMarkdownTurn = { role: 'user' | 'assistant'; text: string }

export function formatConversationMarkdown(turns: readonly ConversationMarkdownTurn[]): string {
  return turns
    .filter((turn) => turn.text.trim())
    .map(({ role, text }) => `## ${role === 'user' ? 'User' : 'Assistant'}\n\n${text}`)
    .join('\n\n')
}
