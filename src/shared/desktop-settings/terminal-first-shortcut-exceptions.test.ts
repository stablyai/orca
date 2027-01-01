import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../orca-profiles/constants'
import type { GlobalSettings } from '../settings/global-settings-types'
import {
  isValidGlobalSettingValue,
  sanitizeLoadedGlobalSettings,
  validateDesktopSettingsUpdate
} from './desktop-settings-update-schema'

describe('terminalFirstShortcutExceptions setting', () => {
  it('defaults to an empty list so terminal-first behavior is unchanged', () => {
    expect(getDefaultSettings('/home/u').terminalFirstShortcutExceptions).toEqual([])
  })

  it('admits known action ids and rejects unknown ones', () => {
    expect(
      validateDesktopSettingsUpdate({ terminalFirstShortcutExceptions: ['tab.newTerminal'] })
    ).toEqual({ terminalFirstShortcutExceptions: ['tab.newTerminal'] })
    expect(validateDesktopSettingsUpdate({ terminalFirstShortcutExceptions: [] })).toEqual({
      terminalFirstShortcutExceptions: []
    })
    expect(() =>
      validateDesktopSettingsUpdate({ terminalFirstShortcutExceptions: ['not.an.action'] })
    ).toThrow('Invalid settings update: terminalFirstShortcutExceptions')
    expect(() =>
      validateDesktopSettingsUpdate({ terminalFirstShortcutExceptions: 'tab.newTerminal' })
    ).toThrow('Invalid settings update: terminalFirstShortcutExceptions')
    expect(
      isValidGlobalSettingValue('terminalFirstShortcutExceptions', ['tab.newTerminal'], 'write')
    ).toBe(true)
    expect(isValidGlobalSettingValue('terminalFirstShortcutExceptions', ['nope'], 'write')).toBe(
      false
    )
  })

  it('keeps valid stored exceptions and repairs invalid values back to the default', () => {
    const defaults = getDefaultSettings('/home/u')
    const kept = sanitizeLoadedGlobalSettings(
      { ...defaults, terminalFirstShortcutExceptions: ['tab.newTerminal', 'tab.close'] },
      defaults
    )
    expect(kept.repaired).toBe(false)
    expect(kept.settings.terminalFirstShortcutExceptions).toEqual(['tab.newTerminal', 'tab.close'])

    const repaired = sanitizeLoadedGlobalSettings(
      {
        ...defaults,
        terminalFirstShortcutExceptions: ['not.an.action']
      } as unknown as GlobalSettings,
      defaults
    )
    expect(repaired.repaired).toBe(true)
    expect(repaired.settings.terminalFirstShortcutExceptions).toEqual([])

    const wrongType = sanitizeLoadedGlobalSettings(
      {
        ...defaults,
        terminalFirstShortcutExceptions: 'tab.newTerminal'
      } as unknown as GlobalSettings,
      defaults
    )
    expect(wrongType.repaired).toBe(true)
    expect(wrongType.settings.terminalFirstShortcutExceptions).toEqual([])
  })
})
