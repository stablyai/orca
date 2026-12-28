import { afterEach, describe, expect, it } from 'vitest'
import { atom, Button, derived, env, h, on, read, set, Stack, Text } from './orca-module'
import type { OrcaPanelContext } from './declarative-runtime-types'
import { createMockHost } from '../testing/testing-host'
import { mountPanel, type TestPanel } from '../testing/testing-panel'

let mounted: TestPanel | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('declarative panel reactive env.locale', () => {
  it('re-renders components reading env.locale in place while preserving atom state', async () => {
    const count = atom(0)
    const banner = derived(() => `${env.locale}:${read(count)}`)
    const listenerSeen: { payload: unknown; envLocale: string }[] = []

    const panel = await mountPanel(
      {
        setup(ctx: OrcaPanelContext) {
          ctx.subscriptions.push(
            on('locale', (payload) => {
              listenerSeen.push({ payload, envLocale: env.locale })
            })
          )
        },
        default() {
          return h(
            Stack,
            null,
            h(Text, { key: 'direct' }, env.locale),
            h(Text, { key: 'derived' }, read(banner)),
            h(Button, { onPress: () => set(count, read(count) + 1) }, 'Increment')
          )
        }
      },
      { host: createMockHost({}, []), locale: 'en' }
    )
    mounted = panel

    await panel.press({ role: 'button', text: 'Increment' })
    expect(panel.find({ testId: 'direct' })?.text).toBe('en')
    expect(panel.find({ testId: 'derived' })?.text).toBe('en:1')

    await panel.emit('locale', { locale: 'zh-Hans' })

    expect(panel.find({ testId: 'direct' })?.text).toBe('zh-Hans')
    expect(panel.find({ testId: 'derived' })?.text).toBe('zh-Hans:1')
    expect(listenerSeen).toEqual([{ payload: { locale: 'zh-Hans' }, envLocale: 'zh-Hans' }])
    expect(panel.errors).toEqual([])
  })

  it('suppresses invalid locale notifications and delivers normalized locale payloads', async () => {
    const seen: { payload: unknown; envLocale: string }[] = []
    const panel = await mountPanel(
      {
        setup(ctx: OrcaPanelContext) {
          ctx.subscriptions.push(
            on('locale', (payload) => {
              seen.push({ payload, envLocale: env.locale })
            })
          )
        },
        default() {
          return h(Text, { key: 'locale' }, env.locale)
        }
      },
      {
        host: createMockHost({}, []),
        locale: 'de'
      }
    )
    mounted = panel

    expect(panel.find({ testId: 'locale' })?.text).toBe('de')
    for (const bad of [
      null,
      undefined,
      'fr',
      {},
      { locale: '' },
      { locale: '   ' },
      { locale: 99 }
    ]) {
      await panel.emit('locale', bad)
    }
    expect(panel.find({ testId: 'locale' })?.text).toBe('de')
    expect(seen).toEqual([])

    await panel.emit('locale', { locale: ' fr ' })
    expect(panel.find({ testId: 'locale' })?.text).toBe('fr')
    expect(seen).toEqual([{ payload: { locale: 'fr' }, envLocale: 'fr' }])

    // Repeating the same normalized locale must not invoke listeners again.
    await panel.emit('locale', { locale: 'fr' })
    await panel.emit('locale', { locale: '  fr  ' })
    expect(seen).toEqual([{ payload: { locale: 'fr' }, envLocale: 'fr' }])
    expect(panel.errors).toEqual([])
  })
})
