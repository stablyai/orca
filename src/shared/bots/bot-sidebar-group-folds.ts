export const BOT_SIDEBAR_GROUP_FOLD_PREFIX = 'bot-group:'

export function getBotSidebarGroupFoldKey(groupKey: string): string {
  return `${BOT_SIDEBAR_GROUP_FOLD_PREFIX}${groupKey}`
}
