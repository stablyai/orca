import { describe, expect, it } from 'vitest'
import type { Bot } from '../bot-types'
import {
  chooseLarkProactiveApp,
  larkAppShortId,
  larkProactiveAppName,
  preferredLarkApp
} from './lark-proactive-app'

const bot = (apps: string[], preferred?: string): Pick<Bot, 'larkApps' | 'preferredLarkAppId'> => ({
  larkApps: apps.map((appId) => ({ appId, region: 'lark' as const })),
  ...(preferred ? { preferredLarkAppId: preferred } : {})
})

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'

describe('which app a bot’s own Feishu/Lark message goes through', () => {
  it('uses a named app even when another is preferred', () => {
    expect(chooseLarkProactiveApp(bot([APP_A, APP_B], APP_A), APP_B)).toEqual({
      ok: true,
      appId: APP_B,
      via: 'named'
    })
  })

  it('refuses a named app the bot is not bound to', () => {
    expect(chooseLarkProactiveApp(bot([APP_A]), 'cli_cccccccccccccccc')).toEqual({
      ok: false,
      refusal: 'app_not_found',
      appIds: [APP_A]
    })
  })

  it('follows the preferred app when none is named', () => {
    expect(chooseLarkProactiveApp(bot([APP_A, APP_B], APP_B))).toEqual({
      ok: true,
      appId: APP_B,
      via: 'preferred'
    })
  })

  it('keeps a single app working without a preference', () => {
    expect(chooseLarkProactiveApp(bot([APP_A]))).toEqual({ ok: true, appId: APP_A, via: 'only' })
  })

  it('refuses rather than guessing when several apps are bound and none is preferred', () => {
    expect(chooseLarkProactiveApp(bot([APP_A, APP_B]))).toEqual({
      ok: false,
      refusal: 'app_ambiguous',
      appIds: [APP_A, APP_B]
    })
  })

  it('refuses when the preferred app is no longer bound, even if another app remains', () => {
    // The stale app is named separately: the bound list is still connected and must not be blamed.
    expect(chooseLarkProactiveApp(bot([APP_A], APP_B))).toEqual({
      ok: false,
      refusal: 'preferred_app_unavailable',
      appIds: [APP_A],
      staleAppId: APP_B
    })
  })

  it('treats a bot with no app as unconnected', () => {
    expect(chooseLarkProactiveApp(bot([], APP_A))).toEqual({ ok: false, refusal: 'no_feishu_app' })
  })

  it('knows the preferred app record only while it is still bound', () => {
    expect(preferredLarkApp(bot([APP_A, APP_B], APP_B))?.appId).toBe(APP_B)
    expect(preferredLarkApp(bot([APP_A], APP_B))).toBeNull()
    expect(preferredLarkApp(bot([APP_A]))).toBeNull()
  })

  it('names an app by its own name and an App ID tail, so same-named apps differ', () => {
    const two = larkProactiveAppName({ appId: APP_A, botName: 'Scout' }, 'Fallback')
    expect(two).toBe(`Scout · ${larkAppShortId(APP_A)}`)
    expect(larkProactiveAppName({ appId: APP_B, botName: 'Scout' }, 'Fallback')).not.toBe(two)
    // An app with neither name falls back to the bot's.
    expect(larkProactiveAppName({ appId: APP_A }, 'Scout')).toBe(`Scout · ${larkAppShortId(APP_A)}`)
  })
})
