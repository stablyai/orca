// Shared formatting for a bot's name line and in-turn Orca rules updates (used by main and CLI eval).

/** The line that states the bot's name, shared between the launch prompt and a rename update. */
export function botNameLine(name: string): string {
  return `Your name is ${name}. If SOUL.md names you differently, use ${name}.`
}

const BOT_RULES_UPDATE_COPY =
  '[Orca rules update: your name and the Orca instructions below replace all earlier Orca instructions (its Tools and Rules sections, or everything before SOUL.md); SOUL.md, MEMORY.md and the request are unchanged.]'

/** What an update sends: the launch prompt's name line, then the block. */
export const formatBotRulesText = ({ block, name }: { block: string; name: string }): string =>
  `${botNameLine(name)}\n\n${block}`

/** Sent instead of the block when a compaction just put the current one back into the opening. */
export const BOT_RULES_IN_OPENING =
  '[Orca: Your name and the Orca instructions in the system prompt are current. They supersede all earlier Orca rules updates in this chat.]'

/** Turn-text prefix production sends when a running chat's rules block or name changes. */
export const formatBotRulesUpdate = (rules: { block: string; name: string }): string =>
  `${BOT_RULES_UPDATE_COPY}\n\n${formatBotRulesText(rules)}`
