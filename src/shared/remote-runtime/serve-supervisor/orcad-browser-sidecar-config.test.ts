import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
  DEFAULT_ORCAD_BROWSER_SIDECAR_MODE,
  MAX_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
  MIN_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
  ORCA_BROWSER_IDLE_TIMEOUT_ENV,
  ORCA_BROWSER_SIDECAR_ENV,
  parseOrcadBrowserIdleTimeoutMs,
  parseOrcadBrowserSidecarMode,
  resolveOrcadBrowserSidecarMode
} from './orcad-browser-sidecar-config'
import { foregroundReplacementServeArgs, orcadServeArgs, serveOptionArgs } from './orcad-serve-argv'
import { getServeFlagTypoError, getServeOptionValidationError } from './serve-option-validation'

describe('orcad browser sidecar shared config and serve argv forwarding', () => {
  it('defaults to on-demand and parses valid modes from flags and environment', () => {
    expect(DEFAULT_ORCAD_BROWSER_SIDECAR_MODE).toBe('on-demand')
    expect(resolveOrcadBrowserSidecarMode({ env: {} })).toBe('on-demand')
    expect(resolveOrcadBrowserSidecarMode({ env: { [ORCA_BROWSER_SIDECAR_ENV]: '' } })).toBe(
      'on-demand'
    )
    expect(resolveOrcadBrowserSidecarMode({ env: { [ORCA_BROWSER_SIDECAR_ENV]: 'eager' } })).toBe(
      'eager'
    )
    expect(resolveOrcadBrowserSidecarMode({ env: { [ORCA_BROWSER_SIDECAR_ENV]: 'off' } })).toBe(
      'off'
    )
    expect(resolveOrcadBrowserSidecarMode({ noBrowser: true, env: {} })).toBe('off')
    // CLI flag overrides environment variable.
    expect(
      resolveOrcadBrowserSidecarMode({
        noBrowser: true,
        env: { [ORCA_BROWSER_SIDECAR_ENV]: 'eager' }
      })
    ).toBe('off')
    expect(
      resolveOrcadBrowserSidecarMode({
        flagMode: 'eager',
        env: { [ORCA_BROWSER_SIDECAR_ENV]: 'off' }
      })
    ).toBe('eager')
  })

  it('rejects conflicting and invalid sidecar modes fail-closed', () => {
    expect(() =>
      resolveOrcadBrowserSidecarMode({ noBrowser: true, flagMode: 'eager', env: {} })
    ).toThrow(/--no-browser.*--browser-sidecar/)
    expect(() =>
      resolveOrcadBrowserSidecarMode({ noBrowser: true, flagMode: 'off', env: {} })
    ).toThrow(/--no-browser.*--browser-sidecar/)
    expect(() => parseOrcadBrowserSidecarMode('invalid', '--browser-sidecar')).toThrow(
      /on-demand.*eager.*off/
    )
    expect(() => parseOrcadBrowserSidecarMode('   ', '--browser-sidecar')).toThrow(
      /on-demand.*eager.*off/
    )
    expect(() =>
      resolveOrcadBrowserSidecarMode({ env: { [ORCA_BROWSER_SIDECAR_ENV]: 'always' } })
    ).toThrow(/ORCA_BROWSER_SIDECAR/)
  })

  it('parses, disables (0), clamps, and deterministically handles invalid idle timeouts', () => {
    expect(parseOrcadBrowserIdleTimeoutMs({})).toEqual({
      idleTimeoutMs: DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
      warning: null
    })
    expect(parseOrcadBrowserIdleTimeoutMs({ [ORCA_BROWSER_IDLE_TIMEOUT_ENV]: '0' })).toEqual({
      idleTimeoutMs: null,
      warning: null
    })
    expect(parseOrcadBrowserIdleTimeoutMs({ [ORCA_BROWSER_IDLE_TIMEOUT_ENV]: '50' })).toEqual({
      idleTimeoutMs: MIN_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
      warning: null
    })
    expect(
      parseOrcadBrowserIdleTimeoutMs({ [ORCA_BROWSER_IDLE_TIMEOUT_ENV]: '999999999' })
    ).toEqual({
      idleTimeoutMs: MAX_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
      warning: null
    })
    expect(parseOrcadBrowserIdleTimeoutMs({ [ORCA_BROWSER_IDLE_TIMEOUT_ENV]: '60000' })).toEqual({
      idleTimeoutMs: 60_000,
      warning: null
    })
    for (const invalid of ['-100', 'abc', '1.5', 'NaN']) {
      const parsed = parseOrcadBrowserIdleTimeoutMs({ [ORCA_BROWSER_IDLE_TIMEOUT_ENV]: invalid })
      expect(parsed.idleTimeoutMs).toBe(DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS)
      expect(parsed.warning).toContain(ORCA_BROWSER_IDLE_TIMEOUT_ENV)
    }
  })

  it('forwards browserSidecar across serveOptionArgs, orcadServeArgs, and supervisor replacement', () => {
    expect(orcadServeArgs({})).not.toContain('--browser-sidecar')
    expect(orcadServeArgs({ browserSidecar: 'off' })).toContain('--browser-sidecar')
    expect(orcadServeArgs({ browserSidecar: 'off' })).toContain('off')
    expect(serveOptionArgs({ browserSidecar: 'eager' }, '--serve-')).toEqual([
      '--serve-browser-sidecar',
      'eager'
    ])

    const replacement = foregroundReplacementServeArgs({
      browserSidecar: 'off',
      mobilePairing: true,
      supervise: true
    })
    expect(replacement.browserSidecar).toBe('off')
    expect(orcadServeArgs(replacement)).toEqual(
      expect.arrayContaining(['--browser-sidecar', 'off'])
    )

    expect(
      getServeFlagTypoError(['--serve', '--no-browser', '--browser-sidecar', 'off'])
    ).toBeNull()
    expect(
      getServeOptionValidationError({
        noPairing: false,
        mobilePairing: false,
        recipeJson: false,
        projectRoot: null,
        noBrowser: true,
        browserSidecar: 'eager'
      })
    ).toContain('--no-browser')
  })
})
