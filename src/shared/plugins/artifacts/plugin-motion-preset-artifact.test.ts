import { describe, expect, it } from 'vitest'
import {
  isPluginMotionPresetRegistration,
  parsePluginMotionArtifact
} from './plugin-motion-preset-artifact'

const VALID_ARTIFACT = {
  schemaVersion: 1,
  presets: [
    {
      id: 'aurora',
      title: 'Aurora',
      targets: ['rightSidebar.activityBar', 'chat.rightSidebarSegments'],
      events: {
        switch: {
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
        press: { kind: 'press-scale', scale: 0.97, durationMs: 90, easing: 'out-cubic' },
        hover: {
          kind: 'glow',
          color: 'token:--color-pill-active-bg',
          opacity: 0.22,
          durationMs: 120
        }
      }
    }
  ]
}

function text(value: unknown): string {
  return JSON.stringify(value)
}

function mutated(mutate: (value: typeof VALID_ARTIFACT) => void): string {
  const value = structuredClone(VALID_ARTIFACT)
  mutate(value)
  return text(value)
}

describe('plugin motion preset artifact', () => {
  it('parses a valid artifact in strict and tolerant modes', () => {
    for (const strictness of ['strict', 'tolerant'] as const) {
      const artifact = parsePluginMotionArtifact(text(VALID_ARTIFACT), strictness)
      expect(artifact.presets).toHaveLength(1)
      expect(artifact.presets[0]).toMatchObject({
        id: 'aurora',
        title: 'Aurora',
        targets: ['rightSidebar.activityBar', 'chat.rightSidebarSegments']
      })
      expect(artifact.presets[0]?.events.switch).toMatchObject({
        kind: 'slide-magnetic',
        durationMs: 320
      })
    }
  })

  it('rejects unknown fields, targets, kinds, colors and duplicates in strict mode', () => {
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => Object.assign(value, { future: true })),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => Object.assign(value.presets[0]!, { future: true })),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          value.presets[0]!.targets = ['mainTabBar']
        }),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          value.presets[0]!.targets = ['rightSidebar.activityBar', 'rightSidebar.activityBar']
        }),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          value.presets.push(structuredClone(value.presets[0]!))
        }),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          ;(value.presets[0]!.events.switch as { kind: string }).kind = 'unknown-kind'
        }),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          ;(value.presets[0]!.events.switch as Record<string, unknown>).future = true
        }),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          ;(
            value.presets[0]!.events.switch as { indicator: Record<string, unknown> }
          ).indicator.fill = 'token:--missing'
        }),
        'strict'
      )
    ).toThrow()
    expect(() =>
      parsePluginMotionArtifact(
        mutated((value) => {
          Reflect.deleteProperty(value.presets[0]!.events, 'switch')
          Reflect.deleteProperty(value.presets[0]!.events, 'press')
          Reflect.deleteProperty(value.presets[0]!.events, 'hover')
        }),
        'strict'
      )
    ).toThrow()
  })

  it('skips future fields, targets, events and invalid presets in tolerant mode', () => {
    const artifact = parsePluginMotionArtifact(
      text({
        schemaVersion: 1,
        future: true,
        presets: [
          {
            id: 'aurora',
            title: 'Aurora',
            targets: ['rightSidebar.activityBar', 'future.target'],
            events: {
              switch: {
                kind: 'slide-magnetic',
                durationMs: 9999,
                easing: 'custom-easing',
                future: true,
                indicator: { fill: 'token:--not-real', glow: { opacity: 2, spreadPx: 100 } }
              },
              update: { kind: 'glow' },
              hover: { kind: 'unknown-kind' }
            }
          },
          {
            id: 'only-future-target',
            title: 'Gone',
            targets: ['future.target'],
            events: { hover: {} }
          },
          {
            id: 'aurora',
            title: 'Duplicate',
            targets: ['rightSidebar.activityBar'],
            events: { press: { kind: 'press-scale' } }
          }
        ]
      }),
      'tolerant'
    )
    expect(artifact.presets).toHaveLength(1)
    expect(artifact.presets[0]).toMatchObject({
      id: 'aurora',
      title: 'Aurora',
      targets: ['rightSidebar.activityBar'],
      events: {
        switch: {
          kind: 'slide-magnetic',
          durationMs: 1000,
          easing: 'out-cubic',
          indicator: { glow: { opacity: 1, spreadPx: 32 } }
        }
      }
    })
    expect((artifact.presets[0]?.events.hover ?? null) === null).toBe(true)
  })

  it('skips newer schema versions and throws on unreadable JSON', () => {
    expect(
      parsePluginMotionArtifact(
        text({ schemaVersion: 2, presets: [VALID_ARTIFACT.presets[0]] }),
        'tolerant'
      ).presets
    ).toEqual([])
    expect(() => parsePluginMotionArtifact('{', 'tolerant')).toThrow()
    expect(() => parsePluginMotionArtifact('[]', 'strict')).toThrow()
    expect(() => parsePluginMotionArtifact('[]', 'tolerant')).toThrow()
  })

  it('validates renderer registrations fail-closed', () => {
    const registration = {
      id: 'plugin:samples.demo/aurora',
      pluginKey: 'samples.demo',
      pluginName: 'Demo',
      label: 'Aurora',
      revision: 'r1',
      targets: ['rightSidebar.activityBar'],
      events: {
        switch: {
          kind: 'fade',
          durationMs: 200,
          easing: 'out-cubic',
          fromOpacity: 0.5,
          toOpacity: 1
        }
      }
    }
    expect(isPluginMotionPresetRegistration(registration)).toBe(true)
    expect(isPluginMotionPresetRegistration({ ...registration, id: 'aurora' })).toBe(false)
    expect(isPluginMotionPresetRegistration({ ...registration, targets: ['mainTabBar'] })).toBe(
      false
    )
    expect(isPluginMotionPresetRegistration({ ...registration, events: {} })).toBe(false)
    expect(isPluginMotionPresetRegistration({ ...registration, revision: 3 })).toBe(false)
    expect(
      isPluginMotionPresetRegistration({
        ...registration,
        id: 'plugin:local.magnetic-motion/magnetic-slide',
        pluginKey: 'local.magnetic-motion'
      })
    ).toBe(true)
    expect(
      isPluginMotionPresetRegistration({ ...registration, id: 'plugin:other.demo/aurora' })
    ).toBe(false)
    expect(isPluginMotionPresetRegistration({ ...registration, pluginKey: 'other.demo' })).toBe(
      false
    )
    expect(isPluginMotionPresetRegistration({ ...registration, pluginKey: 'samples' })).toBe(false)
    expect(isPluginMotionPresetRegistration({ ...registration, pluginKey: 'samples..demo' })).toBe(
      false
    )
    expect(isPluginMotionPresetRegistration({ ...registration, pluginKey: 'Samples.demo' })).toBe(
      false
    )
    expect(
      isPluginMotionPresetRegistration({ ...registration, id: 'plugin:samples.demo/Bad_Id' })
    ).toBe(false)
    expect(
      isPluginMotionPresetRegistration({
        ...registration,
        pluginName: 'x'.repeat(257)
      })
    ).toBe(false)
    expect(isPluginMotionPresetRegistration({ ...registration, label: 'x'.repeat(129) })).toBe(
      false
    )
    expect(isPluginMotionPresetRegistration({ ...registration, label: 'bad\nlabel' })).toBe(false)
  })
})
