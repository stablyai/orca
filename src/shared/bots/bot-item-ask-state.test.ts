import { expect, it } from 'vitest'
import { botItemAskState } from './bot-item-question-answers'
import type { BotItemEvent } from './bot-items'

const bot = { kind: 'bot', botId: 'b', chatId: 'c' } as const
const ask = (id: string, prompts: string[]): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: bot,
  data: { ask: { questions: prompts.map((prompt) => ({ prompt, options: [] })) } },
  at: 1
})
const reply = (id: string, answers: string, text: string): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { answers, text },
  at: 2
})
const moved = (id: string, to: string, cause?: string): BotItemEvent => ({
  id,
  kind: 'status',
  actor: cause ? { kind: 'owner' } : bot,
  data: { to, ...(cause ? { cause } : {}) },
  at: 3
})

it('says Answered only for the exact ask its replies resolve', () => {
  const two = ask('e1', ['Use the sample file?', 'Ship today?'])
  const first = reply('e2', 'e1', 'Use the sample file? → Yes')
  // One of two lines answered: still waiting.
  expect(botItemAskState({ status: 'needs_you' }, [two, first], 'e1')).toBe('waiting')
  const both = [two, first, reply('e3', 'e1', 'Ship today? → No'), moved('e4', 'working', 'answer')]
  expect(botItemAskState({ status: 'working' }, both, 'e1')).toBe('answered')
  // A later ask replaces an open one; the later one waits.
  const replaced = [two, first, ask('e5', ['Which branch?'])]
  expect(botItemAskState({ status: 'needs_you' }, replaced, 'e1')).toBe('replaced')
  expect(botItemAskState({ status: 'needs_you' }, replaced, 'e5')).toBe('waiting')
  // Moved on without an answer, or an ask whose events aren't loaded, is never Answered.
  expect(botItemAskState({ status: 'working' }, [two, moved('e6', 'working')], 'e1')).toBe('past')
  expect(botItemAskState({ status: 'done' }, [], 'e1')).toBe('past')
  expect(botItemAskState({ status: 'needs_you', waitingAsk: 'e1' }, [], 'e1')).toBe('waiting')
  // Sent with a line skipped: never Answered, whether or not another line got a reply.
  const skip = (decisions: unknown[]): BotItemEvent => ({
    ...reply('e7', 'e1', ''),
    data: { answers: 'e1', text: '', decisions, skipped: [1] }
  })
  expect(botItemAskState({ status: 'working' }, [two, skip([])], 'e1')).toBe('past')
  expect(botItemAskState({ status: 'working' }, [two, skip([{ pick: 'Yes' }])], 'e1')).toBe('past')
})
