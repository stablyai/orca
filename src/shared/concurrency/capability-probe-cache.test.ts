import { describe, expect, it, vi } from 'vitest'
import { CapabilityProbeCache } from './capability-probe-cache'

describe('CapabilityProbeCache', () => {
  it('prevents a stale pre-clear unsupported probe from poisoning the cleared cache or waiter', async () => {
    const cache = new CapabilityProbeCache<string>(60_000)
    const firstProbe = Promise.withResolvers<string>()
    const unsupportedError = new Error('unsupported')

    const firstCall = cache.runWithFallback(
      'wsl:ubuntu',
      () => firstProbe.promise,
      async () => 'first-fallback',
      (error) => error === unsupportedError
    )

    const secondPreferred = vi.fn(async () => 'upgraded-preferred')
    const secondFallback = vi.fn(async () => 'second-fallback')
    const secondCall = cache.runWithFallback(
      'wsl:ubuntu',
      secondPreferred,
      secondFallback,
      (error) => error === unsupportedError
    )

    cache.clear()
    firstProbe.reject(unsupportedError)

    await expect(firstCall).resolves.toBe('first-fallback')
    await expect(secondCall).resolves.toBe('upgraded-preferred')
    expect(secondPreferred).toHaveBeenCalledTimes(1)
    expect(secondFallback).not.toHaveBeenCalled()
    expect(cache.shouldTry('wsl:ubuntu')).toBe(true)
    expect(cache.isKnownSupported('wsl:ubuntu')).toBe(true)
  })

  it('prevents a stale pre-clear supported probe from repopulating the cleared cache', async () => {
    const cache = new CapabilityProbeCache<string>(60_000)
    const firstProbe = Promise.withResolvers<string>()

    const firstCall = cache.runWithFallback(
      'wsl:ubuntu',
      () => firstProbe.promise,
      async () => 'fallback',
      () => false
    )

    cache.clear()
    firstProbe.resolve('stale-supported')

    await expect(firstCall).resolves.toBe('stale-supported')
    expect(cache.isKnownSupported('wsl:ubuntu')).toBe(false)
  })

  it('refreshes LRU recency on rememberUnsupported before trimming to maxEntries', () => {
    const cache = new CapabilityProbeCache<string>(60_000, 2)
    cache.rememberUnsupported('a', 1_000)
    cache.rememberUnsupported('b', 1_000)
    cache.rememberUnsupported('a', 2_000)
    cache.rememberUnsupported('c', 3_000)

    expect(cache.shouldTry('a', 4_000)).toBe(false)
    expect(cache.shouldTry('c', 4_000)).toBe(false)
    expect(cache.shouldTry('b', 4_000)).toBe(true)
  })
})
