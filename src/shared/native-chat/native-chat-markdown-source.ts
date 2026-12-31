import { quoteClaudeInsights } from '../markdown/claude-insight-quotes'
import { openFoldedQuotes } from '../markdown/folded-quote-mark'

/** An agent's words as the chat hands them to its Markdown renderer. */
export const nativeChatMarkdownSource = (markdown: string, growing: boolean): string =>
  quoteClaudeInsights(openFoldedQuotes(markdown), growing)
