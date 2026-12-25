import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUN_AOT_POLICY_CHANNELS,
  validateBunAotPolicyChange
} from '../../../config/scripts/release/check-bun-aot-policy.mjs'
import {
  evaluateBunAotRolloutDecision,
  parseBunAotRolloutPolicy,
  parseBunAotStagedHelperPolicy,
  resolveBunAotEffectiveRolloutPercent
} from './bun-aot-rollout-policy'

describe('parseBunAotRolloutPolicy', () => {
  it('parses valid global, per-platform, and kill-switch policies', () => {
    const parsed = parseBunAotRolloutPolicy(
      JSON.stringify({
        revision: 3,
        killSwitch: false,
        rolloutPercent: 25,
        platforms: { darwin: 50, win32: 10, linux: 100 }
      })
    )
    expect(parsed).toEqual({
      ok: true,
      policy: {
        revision: 3,
        killSwitch: false,
        rolloutPercent: 25,
        platforms: { darwin: 50, win32: 10, linux: 100 }
      }
    })
  })

  it('rejects unknown fields (such as typoed killswitch) and out-of-range percents', () => {
    expect(parseBunAotRolloutPolicy(JSON.stringify({ revision: 1, killswitch: true })).ok).toBe(
      false
    )
    expect(parseBunAotRolloutPolicy(JSON.stringify({ revision: 1, rolloutPercent: 101 })).ok).toBe(
      false
    )
    expect(
      parseBunAotRolloutPolicy(JSON.stringify({ revision: 1, platforms: { freebsd: 10 } })).ok
    ).toBe(false)
    expect(parseBunAotRolloutPolicy(JSON.stringify({ revision: -1 })).ok).toBe(false)
  })

  it('parses the committed channel policy files cleanly', () => {
    const repoRoot = join(import.meta.dirname, '../../..')
    for (const channel of BUN_AOT_POLICY_CHANNELS) {
      const raw = readFileSync(
        join(repoRoot, 'config', 'bun-aot-policy', `${channel}.json`),
        'utf8'
      )
      const parsed = parseBunAotRolloutPolicy(raw)
      expect(parsed.ok).toBe(true)
    }
  })

  it('lets only v2 policies turn macOS on, since apps up to 1.4.319 break on older macOS', () => {
    const validate = (channel: string, policy: object) =>
      validateBunAotPolicyChange({
        channel,
        baseRaw: null,
        candidateRaw: JSON.stringify({ revision: 7, ...policy })
      })
    expect(() => validate('stable', { platforms: { darwin: 1 } })).toThrow(/keep darwin at 0/)
    expect(() => validate('stable', { rolloutPercent: 5 })).toThrow(/keep darwin at 0/)
    expect(() => validate('next', { platforms: { darwin: 0, 'darwin-pre-14.6': 0 } })).toThrow(
      /reject the darwin-pre-14.6 platform/
    )
    const ramp = { platforms: { darwin: 50, 'darwin-pre-14.6': 5 } }
    expect(validate('v2/stable', ramp)).toEqual({ revision: 7, ...ramp })
  })

  it('lets apps skip staged-helper names they do not know, while CI rejects them', () => {
    const later = {
      revision: 4,
      helpers: { 'macos-daemon': { rolloutPercent: 5, later: 1 }, later: 'x' }
    }
    expect(parseBunAotStagedHelperPolicy(JSON.stringify(later))).toEqual({
      ok: true,
      policy: { revision: 4, helpers: { 'macos-daemon': { rolloutPercent: 5 } } }
    })
    const validate = (revision: number, helpers: object) =>
      validateBunAotPolicyChange({
        channel: 'staged-helpers/stable',
        baseRaw: JSON.stringify({
          revision: 1,
          helpers: { 'macos-computer-sidecar': { rolloutPercent: 0 } }
        }),
        candidateRaw: JSON.stringify({ revision, helpers })
      })
    expect(() => validate(2, { 'macos-computer-sidecar': { killswitch: true } })).toThrow(
      /would ignore/
    )
    expect(() => validate(2, { 'mac-daemon': { rolloutPercent: 5 } })).toThrow(/would ignore/)
    expect(() => validate(2, { 'macos-computer-sidecar': { rolloutPercent: 101 } })).toThrow(
      /is invalid/
    )
    expect(() => validate(1, { 'macos-computer-sidecar': { rolloutPercent: 5 } })).toThrow(
      /without incrementing revision/
    )
    expect(() => validate(2, { 'macos-daemon': { rolloutPercent: 0 } })).toThrow(
      /keep macos-daemon killed/
    )
    expect(validate(2, { 'macos-computer-sidecar': { killSwitch: true } }).revision).toBe(2)
  })

  it('requires incrementing revision whenever policy behavior changes', () => {
    const baseRaw = JSON.stringify({ revision: 1, rolloutPercent: 0 })
    expect(() =>
      validateBunAotPolicyChange({
        channel: 'v2/stable',
        baseRaw,
        candidateRaw: JSON.stringify({ revision: 1, killSwitch: true, rolloutPercent: 0 })
      })
    ).toThrow(/without incrementing revision/)
    expect(() =>
      validateBunAotPolicyChange({
        channel: 'v2/stable',
        baseRaw: JSON.stringify({ revision: 2, rolloutPercent: 10 }),
        candidateRaw: JSON.stringify({ revision: 1, rolloutPercent: 10 })
      })
    ).toThrow(/regressed revision/)
    expect(
      validateBunAotPolicyChange({
        channel: 'v2/stable',
        baseRaw,
        candidateRaw: JSON.stringify({ revision: 2, killSwitch: true, rolloutPercent: 0 })
      })
    ).toEqual({ revision: 2, killSwitch: true, rolloutPercent: 0 })
  })
})

describe('evaluateBunAotRolloutDecision', () => {
  it('enforces precedence: killSwitch > explicit optOut > explicit optIn > platform rollout bucket', () => {
    const policy = { revision: 2, rolloutPercent: 25, platforms: { win32: 10 } }

    // Kill-switch overrides even manual opt-in.
    expect(
      evaluateBunAotRolloutDecision({
        optIn: true,
        optOut: false,
        bucket: 0,
        platform: 'darwin',
        policy: { revision: 3, killSwitch: true, rolloutPercent: 100 }
      })
    ).toEqual({ enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: true })

    // Explicit opt-out blocks staged rollout even at 100%.
    expect(
      evaluateBunAotRolloutDecision({
        optIn: false,
        optOut: true,
        bucket: 0,
        platform: 'darwin',
        policy: { revision: 3, rolloutPercent: 100 }
      })
    ).toEqual({ enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: false })

    // Explicit opt-in works even when rollout is 0%.
    expect(
      evaluateBunAotRolloutDecision({
        optIn: true,
        optOut: false,
        bucket: 99,
        platform: 'darwin',
        policy: { revision: 1, rolloutPercent: 0 }
      })
    ).toEqual({
      enabled: true,
      enrollment: 'opt_in',
      enrolledByRollout: false,
      killSwitched: false
    })

    // Per-platform rollout override scopes win32 independently from darwin.
    expect(resolveBunAotEffectiveRolloutPercent(policy, 'darwin')).toBe(25)
    expect(resolveBunAotEffectiveRolloutPercent(policy, 'win32')).toBe(10)
    expect(
      evaluateBunAotRolloutDecision({
        optIn: false,
        optOut: false,
        bucket: 15,
        platform: 'win32',
        policy
      }).enabled
    ).toBe(false)
    expect(
      evaluateBunAotRolloutDecision({
        optIn: false,
        optOut: false,
        bucket: 15,
        platform: 'darwin',
        policy
      })
    ).toEqual({
      enabled: true,
      enrollment: 'rollout',
      enrolledByRollout: true,
      killSwitched: false
    })
  })
})
