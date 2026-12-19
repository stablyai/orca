/** What a bot item ask's desktop banner opens: the item in the bot whose home is `worktreeId`, on
 *  `executionHost` when a paired server relayed it (absent: this computer). */
export type BotItemNoticeTarget = {
  worktreeId: string
  itemUid: string
  executionHost?: `runtime:${string}`
}
