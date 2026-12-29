// The agents a bot can run on; its own module so the record and share schemas both read it.
import * as z from 'zod'
import type { NativeChatAgent } from '../../agent-launch/permissions/agent-chat-permission-support'
import { isValidCustomAcpAgentId } from '../../acp/custom-acp-agents'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Native-chat agents a bot cannot run on yet; each waits on a live check of its preamble delivery. */
export const BOT_HELD_BACK_AGENTS = [] as const

/** Bots run in a native chat; every native-chat agent but the held-back ones. */
export const BOT_AGENTS = [
  'claude',
  'codex',
  'antigravity',
  'grok',
  'opencode',
  'omp',
  'pi',
  'cursor',
  'hermes',
  'copilot',
  'opencode2',
  'kimi',
  'kiro',
  'aug',
  'goose',
  'kilo',
  'mimo-code',
  'minimax-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'mistral-vibe',
  'muse',
  'dsh',
  'qoder-cn',
  'zcode'
] as const satisfies readonly Exclude<NativeChatAgent, (typeof BOT_HELD_BACK_AGENTS)[number]>[]

export type BuiltInBotAgent = (typeof BOT_AGENTS)[number]
export type BotAgent = BuiltInBotAgent | (string & {})

/** Built-in bot agent or a user-defined custom ACP agent id. */
export function isBuiltInBotAgent(agent: string): agent is BuiltInBotAgent {
  return BOT_AGENTS.some((entry) => entry === agent)
}

export function isValidBotAgent(agent: string): agent is BotAgent {
  return isBuiltInBotAgent(agent) || isValidCustomAcpAgentId(agent)
}

export const BotAgentSchema = lazyZodSchema(() =>
  z.string().refine(isValidBotAgent, 'Invalid bot agent')
)
