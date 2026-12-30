import { describe, expect, it } from 'vitest'
import { parseMotionEffect } from './motion-effect-protocol'

describe('host motion effect protocol', () => {
  it('normalizes a declarative slide-magnetic switch effect', () => {
    const result = parseMotionEffect(
      'switch',
      {
        kind: 'slide-magnetic',
        durationMs: 320,
        easing: 'out-cubic',
        stretch: { min: 1.05, max: 1.09, midOffset: 0.62, midScale: 0.96 },
        indicator: {
          fill: 'token:--color-pill-active-bg',
          radius: 'md',
          glow: { color: 'token:--color-pill-active-bg', spreadPx: 12, opacity: 0.35 },
          fade: { fromOpacity: 0.55, toOpacity: 1 }
        },
        icon: { scale: { from: 1, to: 1 }, opacity: { from: 1, to: 1 } }
      },
      'strict'
    )
    expect(result).toMatchObject({
      ok: true,
      value: {
        kind: 'slide-magnetic',
        durationMs: 320,
        easing: 'out-cubic',
        stretch: { min: 1.05, max: 1.09, midOffset: 0.62, midScale: 0.96 }
      }
    })
  })

  it('rejects unknown effect kinds for every event', () => {
    for (const eventKind of ['switch', 'press', 'hover'] as const) {
      expect(parseMotionEffect(eventKind, { kind: 'not-a-kind' }, 'strict').ok).toBe(false)
      expect(parseMotionEffect(eventKind, { kind: 'not-a-kind' }, 'tolerant').ok).toBe(false)
    }
    expect(parseMotionEffect('switch', { kind: 'press-scale' }, 'strict').ok).toBe(false)
    expect(parseMotionEffect('press', { kind: 'slide-magnetic' }, 'strict').ok).toBe(false)
    expect(parseMotionEffect('hover', { kind: 'fade' }, 'strict').ok).toBe(false)
  })

  it('rejects unknown properties in strict mode and ignores them in tolerant mode', () => {
    const effect = { kind: 'slide-magnetic', futureOption: true }
    expect(parseMotionEffect('switch', effect, 'strict').ok).toBe(false)
    const tolerant = parseMotionEffect('switch', effect, 'tolerant')
    expect(tolerant).toMatchObject({ ok: true, value: { kind: 'slide-magnetic' } })
    if (tolerant.ok) {
      expect('futureOption' in tolerant.value).toBe(false)
    }
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', indicator: { fill: 'token:--foreground', future: 1 } },
        'strict'
      ).ok
    ).toBe(false)
  })

  it('bounds durations, scales, opacities and spreads', () => {
    expect(
      parseMotionEffect('switch', { kind: 'slide-magnetic', durationMs: 2000 }, 'strict').ok
    ).toBe(false)
    expect(
      parseMotionEffect('switch', { kind: 'slide-magnetic', durationMs: 2000 }, 'tolerant')
    ).toMatchObject({ ok: true, value: { durationMs: 1000 } })
    expect(parseMotionEffect('switch', { kind: 'fade', durationMs: -1 }, 'strict').ok).toBe(false)
    expect(parseMotionEffect('switch', { kind: 'fade', durationMs: -1 }, 'tolerant')).toMatchObject(
      { ok: true, value: { durationMs: 0 } }
    )

    expect(
      parseMotionEffect(
        'switch',
        {
          kind: 'slide-magnetic',
          stretch: { min: 1.05, max: 1.5 },
          indicator: { glow: { opacity: 2, spreadPx: 96 } },
          icon: { scale: { from: 0.1, to: 2 } }
        },
        'strict'
      ).ok
    ).toBe(false)
    expect(
      parseMotionEffect(
        'switch',
        {
          kind: 'slide-magnetic',
          stretch: { min: 1.05, max: 1.5, midScale: 2 },
          indicator: { glow: { opacity: 2, spreadPx: 96 } },
          icon: { scale: { from: 0.1, to: 2 } }
        },
        'tolerant'
      )
    ).toMatchObject({
      ok: true,
      value: {
        stretch: { min: 1.05, max: 1.15, midScale: 1.15 },
        indicator: { glow: { opacity: 1, spreadPx: 32 } },
        icon: { scale: { from: 0.5, to: 1.15 } }
      }
    })

    expect(parseMotionEffect('press', { kind: 'press-scale', scale: 0.2 }, 'strict').ok).toBe(false)
    expect(
      parseMotionEffect('press', { kind: 'press-scale', scale: 0.2 }, 'tolerant')
    ).toMatchObject({ ok: true, value: { scale: 0.85 } })
  })

  it('rejects non-finite numbers and falls back in tolerant mode', () => {
    expect(
      parseMotionEffect('switch', { kind: 'fade', durationMs: Number.POSITIVE_INFINITY }, 'strict')
        .ok
    ).toBe(false)
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'fade', durationMs: Number.POSITIVE_INFINITY },
        'tolerant'
      )
    ).toMatchObject({ ok: true, value: { durationMs: 320 } })
  })

  it('only accepts whitelisted easing names and theme-color syntax', () => {
    expect(parseMotionEffect('switch', { kind: 'fade', easing: 'bounce' }, 'strict').ok).toBe(false)
    expect(
      parseMotionEffect('switch', { kind: 'fade', easing: 'bounce' }, 'tolerant')
    ).toMatchObject({ ok: true, value: { easing: 'out-cubic' } })
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', indicator: { fill: '#ff00aa' } },
        'strict'
      ).ok
    ).toBe(false)
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', indicator: { fill: 'token:--not-a-token' } },
        'strict'
      ).ok
    ).toBe(false)
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', indicator: { fill: 'token:--color-pill-active-bg' } },
        'strict'
      )
    ).toMatchObject({
      ok: true,
      value: { indicator: { fill: 'token:--color-pill-active-bg' } }
    })
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'glow', color: '#ff00aa', opacity: 0.4, spreadPx: 8 },
        'strict'
      )
    ).toMatchObject({ ok: true, value: { kind: 'glow', color: '#ff00aa' } })
    expect(
      parseMotionEffect('switch', { kind: 'glow', color: 'url(javascript:alert(1))' }, 'strict').ok
    ).toBe(false)
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', indicator: { fill: 'var(--color-pill-active-bg)' } },
        'strict'
      ).ok
    ).toBe(false)
  })

  it('requires stretch min not to exceed max', () => {
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', stretch: { min: 1.09, max: 1.05 } },
        'strict'
      ).ok
    ).toBe(false)
    expect(
      parseMotionEffect(
        'switch',
        { kind: 'slide-magnetic', stretch: { min: 1.09, max: 1.05 } },
        'tolerant'
      )
    ).toMatchObject({ ok: true, value: { stretch: { min: 1.09, max: 1.09 } } })
  })
})
