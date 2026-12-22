// What an add's pasted source is, and whether its tool name was made up rather than chosen.
import type { BotToolServer } from './bot-tools'
import { parseBotToolPaste, URL_PASTE } from './bot-tool-paste'

/** A paste that is a bare server URL, whose tool name the parser makes up from the host. */
export const isBotToolUrlPaste = (source: string): boolean => URL_PASTE.test(source.trim())

/** A pasted URL or start command as an add's server, under `name` when the caller gave one. */
export function parseBotToolAddSource(
  source: string,
  platform: NodeJS.Platform,
  name?: string
): BotToolServer {
  const parsed = parseBotToolPaste(source, platform)
  return { ...parsed, name: name ?? parsed.name }
}

/** Whether an add's name was made up from its URL (by the client, or this parser), not chosen. */
export const isGeneratedBotToolName = (add: {
  source?: string
  name?: string
  generatedName?: true
}): boolean =>
  add.generatedName ?? (add.source !== undefined && !add.name && isBotToolUrlPaste(add.source))
