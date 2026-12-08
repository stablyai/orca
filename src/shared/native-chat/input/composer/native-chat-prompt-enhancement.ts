export const PROMPT_ENHANCEMENT_MIN_LENGTH = 4
export const PROMPT_ENHANCEMENT_MAX_LENGTH = 5_000

export type PromptEnhancementInputError = 'empty_input' | 'input_too_long' | 'unsupported_content'

export type PromptEnhancementFailure =
  | PromptEnhancementInputError
  | 'unconfigured'
  | 'rate_limited'
  | 'timeout'
  | 'canceled'
  | 'failed'

export type PromptEnhancementResult =
  | { ok: true; text: string }
  | { ok: false; code: PromptEnhancementFailure }

export type PromptEnhancementApi = {
  enhance: (
    request: PromptEnhancementTarget & { id: string; text: string }
  ) => Promise<PromptEnhancementResult>
  cancel: (id: string) => Promise<void>
}

export type PromptEnhancementTarget = { sessionId: string; agent: string; model: string }

export function supportsPromptEnhancement(agent: string): agent is 'codex' | 'claude' {
  return agent === 'codex' || agent === 'claude'
}

export function promptEnhancementInputError(text: string): PromptEnhancementInputError | null {
  if (text.trim().length < PROMPT_ENHANCEMENT_MIN_LENGTH || !/[\p{L}\p{N}]/u.test(text)) {
    return 'empty_input'
  }
  if (text.length > PROMPT_ENHANCEMENT_MAX_LENGTH) {
    return 'input_too_long'
  }
  if (/^\s*\/\S|(?:^|\s)@\S|\]\((?:bot(?:-chat|-client)?|agent):/u.test(text)) {
    return 'unsupported_content'
  }
  return null
}
