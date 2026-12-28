import { expect, it } from 'vitest'
import { botBudgetRemoteSourceId, readBotBudgetRemoteSource } from './bot-budget-remote-source'

it('round-trips a canonical conversation identity without accepting legacy or ambiguous encodings', () => {
  const source = { conversationId: 'conversation:one', taskId: 'task/%', requestKey: 'request:🦦' }
  const encoded = botBudgetRemoteSourceId(source)
  expect(encoded).toBe('remote-task:v2:conversation%3Aone:task%2F%25:request%3A%F0%9F%A6%A6')
  expect(readBotBudgetRemoteSource(encoded)).toEqual(source)
  expect(botBudgetRemoteSourceId({ ...source, conversationId: 'conversation:two' })).not.toBe(
    encoded
  )
  expect(readBotBudgetRemoteSource('remote-task:task:request')).toBeNull()
  expect(readBotBudgetRemoteSource('remote-task:v2:conversation:task%2fpart:key')).toBeNull()
  expect(readBotBudgetRemoteSource('remote-task:v2:conversation:task:%FF')).toBeNull()
})
