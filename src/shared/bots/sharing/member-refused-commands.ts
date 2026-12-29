// The one list of what a bot may not do in a turn a team Member wrote: the orca CLI names the chat it
// runs in on these methods, and the bot's computer checks them by the same list.

/** What a bot's work needs of `bots.`, and that leaves the bot as it is. Any other `bots.` or
 *  `webhooks.` method is on the list, so a new one is until it is named here. */
const BOT_WORK =
  /^bots\.(asks|chats\.(close|open)|connectors|items\.(add|cancel|comment|done|link|list|reassign|set|show)|work\.(forget|list))$/

const ACCOUNTS_AND_SETTINGS = [
  // Notes to the owner are the owner's agents'; a Member asks in the chat.
  /^ownerMessages\./,
  // Reading which accounts there are is no change; Gmail, Calendar and Drive are work.
  /^accounts\.(?!(list|listData|antigravityList|subscribe|unsubscribe|\w+Status)$)/,
  /^(bitbucket|jira|linear)\.(connect|disconnect|select\w+)$/,
  /^google\.(bot\.set|client\.\w+|default\.set|disconnect|finishSignIn|signIn\.\w+)$/,
  /^orcaAccount\.(selectOrg|signIn\.\w+|signOut)$/,
  /^settings\.(mutate|update)/,
  /^skills\.(?!(discover|getInstallProgress|listManagedInstalls|plan\w+|preview\w+)$)/,
  /^workspaceCleanup\.applyRules$/
]

/** A Member may do these to an automation of their own. */
export const isAutomationWrite = (method: string): boolean =>
  /^automation\.(cancelRun|create|delete|rerun|runNow|update)$/.test(method)

/** Whether a method changes a bot, an automation, or this computer's accounts, settings or skills,
 *  or reaches the owner's agent messages. */
export function memberMayNotRun(method: string): boolean {
  return /^(bots|webhooks)\./.test(method)
    ? !BOT_WORK.test(method)
    : isAutomationWrite(method) || ACCOUNTS_AND_SETTINGS.some((group) => group.test(method))
}
