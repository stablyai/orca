import { describe, expect, it } from 'vitest'
import {
  sanitizeLoadedGlobalSettings,
  validateDesktopSettingsUpdate
} from '../desktop-settings/desktop-settings-update-schema'
import { getDefaultSettings } from '../orca-profiles/constants'
import * as M from './automatic-update-mode'

const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)

describe('automatic-update-mode', () => {
  it('defaults unset to auto while preserving explicit off, notify, and legacy false', () => {
    const [n, r, U] = [M.normalizeAutomaticUpdateMode, M.resolveAutomaticUpdateMode, undefined]
    eq([n(U), n(U, U), n(U, true), n(U, false)], ['auto', 'auto', 'auto', 'notify'])
    eq([n('off'), n('off', false), n('notify')], ['off', 'off', 'notify'])
    eq([n('notify', false), n('auto'), n('auto', true)], ['notify', 'auto', 'auto'])
    eq([n('auto', false), r(U), r({})], ['notify', 'auto', 'auto'])
    eq([r({ automaticUpdateMode: 'off' }), r({ automaticUpdates: false })], ['off', 'notify'])
  })

  it('computes 6h check delay and treats null or future timestamps as due now', () => {
    const [hr, now, d] = [60 * 60 * 1000, 1_700_000_000_000, M.nextAutoUpdateCheckDelayMs]
    eq([M.AUTO_UPDATE_CHECK_INTERVAL_MS, d(null, now), d(now + 1_000, now)], [6 * hr, 0, 0])
    eq([d(now - 2 * hr, now), d(now - 6 * hr, now)], [4 * hr, 0])
  })

  it('defaults autoRestartAfterUpdateWhenIdle to false and validates desktop settings updates', () => {
    const r = M.resolveAutoRestartAfterUpdateWhenIdle
    eq(
      [
        r(undefined),
        r({}),
        r({ autoRestartAfterUpdateWhenIdle: false }),
        r({ autoRestartAfterUpdateWhenIdle: 'true' }),
        r({ autoRestartAfterUpdateWhenIdle: true })
      ],
      [false, false, false, false, true]
    )
    eq(validateDesktopSettingsUpdate({ autoRestartAfterUpdateWhenIdle: true }), {
      autoRestartAfterUpdateWhenIdle: true
    })
    eq(validateDesktopSettingsUpdate({ autoRestartAfterUpdateWhenIdle: false }), {
      autoRestartAfterUpdateWhenIdle: false
    })
    expect(() => validateDesktopSettingsUpdate({ autoRestartAfterUpdateWhenIdle: 'yes' })).toThrow(
      /autoRestartAfterUpdateWhenIdle/
    )
    const defaults = getDefaultSettings('/home/u')
    const corrupted: typeof defaults = JSON.parse(
      JSON.stringify({ ...defaults, autoRestartAfterUpdateWhenIdle: 'yes' })
    )
    const repaired = sanitizeLoadedGlobalSettings(corrupted, defaults)
    eq(repaired.repaired, true)
    eq(r(repaired.settings), false)
  })
})
