// WeChat automation rules: matched on the host that runs the iLink poller, never sent to Orca Cloud.
// Rollback window: the head publisher (connectorTriggers) excludes these at publish time, but a
// host from before this change does not, so rolling back with a saved, enabled WeChat automation
// can forward its rule metadata in a cloud hello. Disable or remove the rule before rolling back.

/** A WeChat DM rule: the owner's message wakes the bot; its own conversation answers, so this is
 *  for automations that run on their own (a schedule-free `--on wechat.message` run). */
export type AutomationWechatTrigger = {
  id: string
  source: 'wechat'
  event: 'message'
  /** Only these WeChat user ids' messages; absent means anyone the bot answers. */
  from?: string[]
}

export function isWechatTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: 'wechat' }> {
  return trigger.source === 'wechat'
}

export function assertWechatTrigger(trigger: AutomationWechatTrigger): void {
  if (trigger.from && trigger.from.some((who) => who.length > 200)) {
    throw new Error(`The wechat.${trigger.event} trigger's filters are too long.`)
  }
}
