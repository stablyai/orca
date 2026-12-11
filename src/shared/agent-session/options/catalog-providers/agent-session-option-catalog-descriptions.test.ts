import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../../i18n/english-translate'
import {
  CLAUDE_SESSION_OPTION_CATALOG,
  translateClaudeBuiltinModelDescription
} from './agent-session-option-catalog-claude-codex'
import {
  GROK_SESSION_OPTION_CATALOG,
  translateGrokBuiltinModelDescription
} from './agent-session-option-catalog-grok'

const zhHant: Record<string, string> = {
  'agentOptions.modelDescription.claudeFable': '能力最強，適合最艱難、耗時最長的任務',
  'agentOptions.modelDescription.claudeOpus': '最適合日常複雜任務',
  'agentOptions.modelDescription.claudeSonnet': '適合日常例行任務，效率高',
  'agentOptions.modelDescription.claudeHaiku': '速度最快，適合快速解答',
  'agentOptions.modelDescription.grok47': 'xAI 最新的前沿模型',
  'agentOptions.modelDescription.grok46': 'xAI 上一代前沿模型',
  'agentOptions.modelDescription.grok45': '較早期的 xAI 前沿模型'
}

const t: CopyTranslate = (key, fallback) => zhHant[key] ?? fallback

describe('builtin model description translation', () => {
  it('translates built-in Claude model descriptions by id and preserves custom host descriptions', () => {
    const opus = CLAUDE_SESSION_OPTION_CATALOG.models.find((m) => m.id === 'opus')!
    expect(translateClaudeBuiltinModelDescription(opus.id, opus.description)).toBe(
      'Best for everyday, complex tasks'
    )
    expect(translateClaudeBuiltinModelDescription(opus.id, opus.description, t)).toBe(
      '最適合日常複雜任務'
    )
    expect(translateClaudeBuiltinModelDescription('opus', 'Opus 5 with 1M context', t)).toBe(
      'Opus 5 with 1M context'
    )
    expect(translateClaudeBuiltinModelDescription('opus', undefined, t)).toBeUndefined()
  })

  it('translates built-in Grok model descriptions by id and leaves unknown models untouched', () => {
    const grok47 = GROK_SESSION_OPTION_CATALOG.models.find((m) => m.id === 'grok-4.7')!
    expect(translateGrokBuiltinModelDescription(grok47.id, grok47.description)).toBe(
      "xAI's latest frontier model"
    )
    expect(translateGrokBuiltinModelDescription(grok47.id, grok47.description, t)).toBe(
      'xAI 最新的前沿模型'
    )
    expect(
      translateGrokBuiltinModelDescription('grok-custom', "xAI's latest frontier model", t)
    ).toBe("xAI's latest frontier model")
  })
})
