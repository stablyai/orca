import { expect, it } from 'vitest'
import { nativeChatModelDuplicateNameDetails } from './native-chat-model-duplicate-names'

const sonnet = (value: string, description: string) => ({
  value,
  label: 'Claude Sonnet 4.6',
  description
})
const details = (rows: { value: string; label: string; description: string }[]) =>
  Object.fromEntries(nativeChatModelDuplicateNameDetails(rows, (row) => row.label ?? ''))

it('gives every row that shares a name a detail no other such row shows', () => {
  const us = 'amazon-bedrock/us.anthropic.claude-sonnet-4-6'
  const global = 'amazon-bedrock/global.anthropic.claude-sonnet-4-6'
  expect(
    details([
      sonnet('anthropic/claude-sonnet-4-6', 'Anthropic'),
      sonnet('amazon-bedrock/claude-sonnet-4-6', 'Bedrock'),
      { value: 'opus', label: 'Opus', description: 'Best for everyday, complex tasks' }
    ])
  ).toEqual({
    'anthropic/claude-sonnet-4-6': 'Anthropic',
    'amazon-bedrock/claude-sonnet-4-6': 'Bedrock'
  })
  // Matching descriptions, or a description that is another row's id: every row shows its id.
  for (const rows of [
    [sonnet(us, 'Bedrock'), sonnet(global, 'Bedrock')],
    [sonnet('anthropic/claude-sonnet-4-6', us), sonnet(us, 'Bedrock'), sonnet(global, 'Bedrock')]
  ]) {
    const shown = Object.values(details(rows))
    expect(new Set(shown).size).toBe(rows.length)
    expect(shown).toEqual(rows.map((row) => row.value))
  }
})
