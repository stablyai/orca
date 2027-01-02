// Mention handling result reported by Feishu/Lark posts: rendered tags and ones left as plain text.
export type LarkMentionDegradeReason = 'not_in_chat' | 'members_unavailable'

export type LarkMentionsResult = {
  rendered: { count: number; ids: string[] }
  degraded: {
    count: number
    ids: string[]
    reasons: { id: string; reason: LarkMentionDegradeReason }[]
  }
}
