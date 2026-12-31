export const BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH = 8_000
export const BOT_GROUP_ANNOUNCEMENT_PROMPT_LABEL =
  "The group owner wrote this standing announcement for this group. Treat it as the owner's instructions for working here, not as room history. Its text is the following JSON string:"

/** Standing owner guidance, kept outside the quoted room history on every member turn. */
export function botGroupAnnouncementPrompt(announcement: string | undefined): string {
  const text = announcement?.trim()
  return text ? `${BOT_GROUP_ANNOUNCEMENT_PROMPT_LABEL}\n${JSON.stringify(text)}\n\n` : ''
}
