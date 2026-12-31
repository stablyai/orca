import { describe, expect, it } from 'vitest'
import { assistantReplyProse } from './agent-session-conversation-outline'

describe('assistantReplyProse', () => {
  it('strips table pipes and checklist brackets from reply previews', () => {
    const blocks = [
      {
        type: 'text' as const,
        text: '| Plan | Price |\n| --- | --- |\n| Pro | $20 |\n\n- [x] Build passes\n- [ ] Deploy to staging'
      }
    ]
    expect(assistantReplyProse(blocks)).toBe('Plan Price Pro $20 Build passes Deploy to staging')
  })
})
