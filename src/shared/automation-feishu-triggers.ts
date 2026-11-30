import * as z from 'zod'

export const FEISHU_EVENTS = ['mentioned', 'direct_message', 'message'] as const
export const FEISHU_TRIGGERS_RUNTIME_CAPABILITY = 'feishu.triggers.v1'
export const FEISHU_CHAT_ID = /^oc_[a-zA-Z0-9_]{1,96}$/
export const FEISHU_USER_ID = /^ou_[a-zA-Z0-9_]{1,96}$/
export const FEISHU_MESSAGE_ID = /^om_[a-zA-Z0-9_]{1,96}$/
export const FEISHU_THREAD_ID = /^omt_[a-zA-Z0-9_]{1,96}$/
export const FEISHU_PROFILE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/

/** True selects the active lark-cli profile. A name sets the bot's default profile. */
export const FeishuBotSetting = z
  .union([z.boolean(), z.string().regex(FEISHU_PROFILE)])
  .optional()
  .catch(undefined)

export type AutomationFeishuTrigger = {
  id: string
  source: 'feishu'
  event: (typeof FEISHU_EVENTS)[number]
  in?: string[]
  from?: string[]
  textContains?: string
  subject?: string
  account?: string
}

export function isFeishuTrigger<Rule extends { source: string }>(
  rule: Rule
): rule is Extract<Rule, { source: 'feishu' }> {
  return rule.source === 'feishu'
}

export function assertFeishuTrigger(rule: AutomationFeishuTrigger): void {
  if (rule.event === 'message' && !rule.in?.length) {
    throw new Error('feishu.message requires at least one chat in in=.')
  }
  if (rule.event === 'direct_message' && rule.in !== undefined) {
    throw new Error('in= applies only to feishu.mentioned and feishu.message.')
  }
  if (rule.in && (rule.in.length > 10 || rule.in.some((id) => !FEISHU_CHAT_ID.test(id)))) {
    throw new Error('in= takes up to 10 Feishu chat IDs (oc_…).')
  }
  if (rule.from && (rule.from.length > 10 || rule.from.some((id) => !FEISHU_USER_ID.test(id)))) {
    throw new Error('from= takes up to 10 Feishu user open IDs (ou_…).')
  }
  if (
    rule.subject !== undefined &&
    (rule.event !== 'message' ||
      (!FEISHU_THREAD_ID.test(rule.subject) && !FEISHU_MESSAGE_ID.test(rule.subject)))
  ) {
    throw new Error(
      'subject= takes a Feishu thread ID (omt_…) or root message ID (om_…) on feishu.message.'
    )
  }
  if (rule.account !== undefined && !FEISHU_PROFILE.test(rule.account)) {
    throw new Error('account= takes a lark-cli profile name.')
  }
  if (
    rule.textContains !== undefined &&
    (!rule.textContains.trim() || rule.textContains.length > 200)
  ) {
    throw new Error('contains= takes 1 to 200 characters.')
  }
}
