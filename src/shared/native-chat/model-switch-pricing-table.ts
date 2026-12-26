export type ModelSwitchTierPricing = {
  /** USD per 1M uncached input tokens in the standard tier. */
  inputPerMillionUsd: number
  /** USD per 1M cache-write tokens in the standard tier (defaults to input rate when omitted). */
  cacheWritePerMillionUsd?: number
  /** Upper bound USD per 1M cache-write tokens (e.g. 1h TTL or cold write surcharge). */
  cacheWriteMaxPerMillionUsd?: number
  /** USD per 1M output tokens in the standard tier. */
  outputPerMillionUsd: number
  /** Prompt token threshold above which long-context tier rates apply to the whole request. */
  longContextThresholdTokens?: number
  longContext?: {
    inputPerMillionUsd: number
    cacheWritePerMillionUsd?: number
    cacheWriteMaxPerMillionUsd?: number
    outputPerMillionUsd: number
  }
}

const OPENAI_LONG_CONTEXT = 272_000
const CLAUDE_SONNET_LONG_CONTEXT = 200_000
const CLAUDE_HAIKU_5_5_LONG_CONTEXT = 100_000

const GPT_5_STANDARD: ModelSwitchTierPricing = { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10 }
const GPT_5_2_STANDARD: ModelSwitchTierPricing = {
  inputPerMillionUsd: 1.75,
  outputPerMillionUsd: 14
}
const GPT_PRO_LONG: ModelSwitchTierPricing = {
  inputPerMillionUsd: 30,
  outputPerMillionUsd: 180,
  longContextThresholdTokens: OPENAI_LONG_CONTEXT,
  longContext: { inputPerMillionUsd: 60, outputPerMillionUsd: 270 }
}
const GPT_5_5_SOL: ModelSwitchTierPricing = {
  inputPerMillionUsd: 5,
  outputPerMillionUsd: 30,
  longContextThresholdTokens: OPENAI_LONG_CONTEXT,
  longContext: { inputPerMillionUsd: 10, outputPerMillionUsd: 45 }
}
const GPT_6_SOL: ModelSwitchTierPricing = {
  inputPerMillionUsd: 2,
  outputPerMillionUsd: 10,
  longContextThresholdTokens: OPENAI_LONG_CONTEXT,
  longContext: { inputPerMillionUsd: 4, outputPerMillionUsd: 15 }
}
const GPT_6_2_ASTRA: ModelSwitchTierPricing = {
  inputPerMillionUsd: 8,
  cacheWritePerMillionUsd: 8,
  cacheWriteMaxPerMillionUsd: 10,
  outputPerMillionUsd: 40,
  longContextThresholdTokens: OPENAI_LONG_CONTEXT,
  longContext: {
    inputPerMillionUsd: 16,
    cacheWritePerMillionUsd: 16,
    cacheWriteMaxPerMillionUsd: 20,
    outputPerMillionUsd: 60
  }
}
const CLAUDE_FABLE_5: ModelSwitchTierPricing = {
  inputPerMillionUsd: 10,
  cacheWritePerMillionUsd: 12.5,
  cacheWriteMaxPerMillionUsd: 20,
  outputPerMillionUsd: 50
}
const CLAUDE_OPUS_5_5: ModelSwitchTierPricing = {
  inputPerMillionUsd: 4,
  cacheWritePerMillionUsd: 5,
  cacheWriteMaxPerMillionUsd: 8,
  outputPerMillionUsd: 20
}
const CLAUDE_OPUS_4_5: ModelSwitchTierPricing = {
  inputPerMillionUsd: 5,
  cacheWritePerMillionUsd: 6.25,
  cacheWriteMaxPerMillionUsd: 10,
  outputPerMillionUsd: 25
}
const CLAUDE_OPUS_4: ModelSwitchTierPricing = {
  inputPerMillionUsd: 15,
  cacheWritePerMillionUsd: 18.75,
  cacheWriteMaxPerMillionUsd: 30,
  outputPerMillionUsd: 75
}
const CLAUDE_SONNET_5: ModelSwitchTierPricing = {
  inputPerMillionUsd: 2,
  cacheWritePerMillionUsd: 2.5,
  cacheWriteMaxPerMillionUsd: 4,
  outputPerMillionUsd: 10
}
const CLAUDE_SONNET_4_LONG: ModelSwitchTierPricing = {
  inputPerMillionUsd: 3,
  cacheWritePerMillionUsd: 3.75,
  cacheWriteMaxPerMillionUsd: 6,
  outputPerMillionUsd: 15,
  longContextThresholdTokens: CLAUDE_SONNET_LONG_CONTEXT,
  longContext: {
    inputPerMillionUsd: 6,
    cacheWritePerMillionUsd: 7.5,
    cacheWriteMaxPerMillionUsd: 12,
    outputPerMillionUsd: 22.5
  }
}

export const BUILTIN_SWITCH_MODEL_PRICING: Readonly<Record<string, ModelSwitchTierPricing>> = {
  'gpt-5': GPT_5_STANDARD,
  'gpt-5.1': GPT_5_STANDARD,
  'gpt-5.1-codex': GPT_5_STANDARD,
  'gpt-5.1-codex-max': GPT_5_STANDARD,
  'gpt-5.1-codex-mini': { inputPerMillionUsd: 0.25, outputPerMillionUsd: 2 },
  'gpt-5.2': GPT_5_2_STANDARD,
  'gpt-5.2-pro': { inputPerMillionUsd: 21, outputPerMillionUsd: 168 },
  'gpt-5.2-codex': GPT_5_2_STANDARD,
  'gpt-5.3': GPT_5_2_STANDARD,
  'gpt-5.3-codex': GPT_5_2_STANDARD,
  'gpt-5.4-mini': { inputPerMillionUsd: 0.75, outputPerMillionUsd: 4.5 },
  'gpt-5.4-nano': { inputPerMillionUsd: 0.2, outputPerMillionUsd: 1.25 },
  'gpt-5.4-pro': GPT_PRO_LONG,
  'gpt-5.4': {
    inputPerMillionUsd: 2.5,
    outputPerMillionUsd: 15,
    longContextThresholdTokens: OPENAI_LONG_CONTEXT,
    longContext: { inputPerMillionUsd: 5, outputPerMillionUsd: 22.5 }
  },
  'gpt-5.5-pro': GPT_PRO_LONG,
  'gpt-5.5': GPT_5_5_SOL,
  'gpt-5.6-sol': GPT_5_5_SOL,
  'gpt-5.6-terra': {
    inputPerMillionUsd: 2,
    outputPerMillionUsd: 12,
    longContextThresholdTokens: OPENAI_LONG_CONTEXT,
    longContext: { inputPerMillionUsd: 4, outputPerMillionUsd: 18 }
  },
  'gpt-5.6-luna': {
    inputPerMillionUsd: 0.2,
    outputPerMillionUsd: 1.2,
    longContextThresholdTokens: OPENAI_LONG_CONTEXT,
    longContext: { inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.8 }
  },
  'gpt-6-astra': {
    inputPerMillionUsd: 10,
    cacheWritePerMillionUsd: 10,
    cacheWriteMaxPerMillionUsd: 12.5,
    outputPerMillionUsd: 50,
    longContextThresholdTokens: OPENAI_LONG_CONTEXT,
    longContext: {
      inputPerMillionUsd: 20,
      cacheWritePerMillionUsd: 20,
      cacheWriteMaxPerMillionUsd: 25,
      outputPerMillionUsd: 75
    }
  },
  'gpt-6-sol': GPT_6_SOL,
  'gpt-6.1-sol': GPT_6_SOL,
  'gpt-6.1-terra': {
    inputPerMillionUsd: 1,
    outputPerMillionUsd: 5,
    longContextThresholdTokens: OPENAI_LONG_CONTEXT,
    longContext: { inputPerMillionUsd: 2, outputPerMillionUsd: 7.5 }
  },
  'gpt-6.2-astra': GPT_6_2_ASTRA,
  'gpt-6.2-sol': GPT_6_SOL,
  'gpt-6.3-astra': GPT_6_2_ASTRA,
  'gpt-6-luna': {
    inputPerMillionUsd: 0.1,
    outputPerMillionUsd: 0.5,
    longContextThresholdTokens: OPENAI_LONG_CONTEXT,
    longContext: { inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.75 }
  },
  'claude-fable-5-2': {
    inputPerMillionUsd: 8,
    cacheWritePerMillionUsd: 10,
    cacheWriteMaxPerMillionUsd: 16,
    outputPerMillionUsd: 40
  },
  'claude-fable-5-1': CLAUDE_FABLE_5,
  'claude-fable-5': CLAUDE_FABLE_5,
  'claude-opus-5-6': CLAUDE_OPUS_5_5,
  'claude-opus-5-5': CLAUDE_OPUS_5_5,
  'claude-opus-5': CLAUDE_OPUS_4_5,
  'claude-opus-4-8': CLAUDE_OPUS_4_5,
  'claude-opus-4-7': CLAUDE_OPUS_4_5,
  'claude-opus-4-6': CLAUDE_OPUS_4_5,
  'claude-opus-4-5': CLAUDE_OPUS_4_5,
  'claude-opus-4-1': CLAUDE_OPUS_4,
  'claude-opus-4': CLAUDE_OPUS_4,
  'claude-sonnet-5-6': CLAUDE_SONNET_5,
  'claude-sonnet-5-5': CLAUDE_SONNET_5,
  'claude-sonnet-5': CLAUDE_SONNET_5,
  'claude-sonnet-4-6': {
    inputPerMillionUsd: 3,
    cacheWritePerMillionUsd: 3.75,
    cacheWriteMaxPerMillionUsd: 6,
    outputPerMillionUsd: 15
  },
  'claude-sonnet-4-5': CLAUDE_SONNET_4_LONG,
  'claude-sonnet-4': CLAUDE_SONNET_4_LONG,
  'claude-haiku-5-5': {
    inputPerMillionUsd: 0.1,
    cacheWritePerMillionUsd: 0.125,
    cacheWriteMaxPerMillionUsd: 0.2,
    outputPerMillionUsd: 0.5,
    longContextThresholdTokens: CLAUDE_HAIKU_5_5_LONG_CONTEXT,
    longContext: {
      inputPerMillionUsd: 0.5,
      cacheWritePerMillionUsd: 0.625,
      cacheWriteMaxPerMillionUsd: 1,
      outputPerMillionUsd: 2.5
    }
  },
  'claude-haiku-4-5': {
    inputPerMillionUsd: 1,
    cacheWritePerMillionUsd: 1.25,
    cacheWriteMaxPerMillionUsd: 2,
    outputPerMillionUsd: 5
  }
}
