import { describe, expect, it } from 'vitest'
import {
  estimateModelSwitchCost,
  inferModelBillingKind,
  modelPickerCostFlag
} from './model-switch-cost'

describe('model switch cost estimator', () => {
  it('flags long-context tier crossing and cold-cache range when switching to GPT-6.3 Astra on a large OpenCode prompt', () => {
    const estimate = estimateModelSwitchCost({
      promptTokens: 481_225,
      fromModelId: 'openai/gpt-6.2-sol',
      targetModelId: 'openai/gpt-6.3-astra'
    })

    expect(estimate.pricingKnown).toBe(true)
    expect(estimate.billingKind).toBe('api_key')
    expect(estimate.exceedsLongContextTier).toBe(true)
    expect(estimate.longContextThresholdTokens).toBe(272_000)
    expect(estimate.activeInputRatePerMillionUsd).toBe(16)
    expect(estimate.activeCacheWriteMaxPerMillionUsd).toBe(20)
    // 481,225 * $16/M = $7.6996; 481,225 * $20/M = $9.6245
    expect(estimate.coldCacheMinUsd).toBeCloseTo(7.6996, 4)
    expect(estimate.coldCacheMaxUsd).toBeCloseTo(9.6245, 4)
    expect(estimate.shouldWarn).toBe(true)
    expect(estimate.warningKey).toBe('gpt-6.3-astra:tier')

    const flag = modelPickerCostFlag({
      promptTokens: 481_225,
      fromModelId: 'openai/gpt-6.2-sol',
      targetModelId: 'openai/gpt-6.3-astra'
    })
    expect(flag).toEqual({ label: '>272k tier · ~$7.70–$9.62', tone: 'warning' })
  })

  it('does not warn when staying on the same model, on subscription/free models, or when pricing is unknown', () => {
    const sameModel = estimateModelSwitchCost({
      promptTokens: 481_225,
      fromModelId: 'openai/gpt-6.3-astra',
      targetModelId: 'openai/gpt-6.3-astra'
    })
    expect(sameModel.shouldWarn).toBe(false)

    const subscription = estimateModelSwitchCost({
      promptTokens: 481_225,
      fromModelId: 'opencode-go/gpt-6.2-sol',
      targetModelId: 'opencode-go/gpt-6.3-astra'
    })
    expect(subscription.billingKind).toBe('subscription')
    expect(subscription.shouldWarn).toBe(false)

    const unknown = estimateModelSwitchCost({
      promptTokens: 481_225,
      fromModelId: 'openai/gpt-6.2-sol',
      targetModelId: 'custom/local-model'
    })
    expect(unknown.pricingKnown).toBe(false)
    expect(unknown.coldCacheMinUsd).toBeNull()
    expect(unknown.shouldWarn).toBe(false)
  })

  it('distinguishes API key billing from subscription usage across provider prefixes and reported costs', () => {
    expect(inferModelBillingKind('openai/gpt-6.3-astra')).toBe('api_key')
    expect(inferModelBillingKind('opencode/big-pickle-free')).toBe('subscription')
    expect(inferModelBillingKind('opencode-go/deepseek-v4.1-flash')).toBe('subscription')
    expect(inferModelBillingKind('custom/model', 0.42)).toBe('api_key')
    expect(inferModelBillingKind('custom/model', 0)).toBe('subscription')
    expect(inferModelBillingKind('custom/model', null)).toBe('unknown')
  })
})
