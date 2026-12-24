import { describe, expect, it } from 'vitest'
import { PROTECTED_SECRET_SLOT } from '../../../main/credentials/protected-secret-persistence'
import { NEW_PROFILE_COHORT_SEEDS } from '../../../main/persistence/loading-store/profile-loading/new-profile-cohort-seeds'
import { getDefaultSettings } from '../../orca-profiles/constants'
import { SETTINGS_KEYS_NAMING_A_PATH } from '../../wsl-move/wsl-move-ui-dispositions'
import {
  fromSettingsFileValue,
  isPortableSettingKey,
  isValidPortableSetting,
  PORTABLE_SETTING_KEYS,
  portableSettingName,
  portableSettingNamed,
  toSettingsFileValue
} from './portable-settings'

const portable: readonly string[] = PORTABLE_SETTING_KEYS

describe('portable settings', () => {
  it('excludes secrets, paths, commands, accounts and permissions', () => {
    const secrets = Object.values(PROTECTED_SECRET_SLOT)
      .filter((slot) => slot.startsWith('settings.'))
      .map((slot) => slot.slice('settings.'.length))
    expect(secrets).toContain('opencodeSessionCookie')
    const unsafe = [
      ...secrets,
      ...Object.keys(SETTINGS_KEYS_NAMING_A_PATH),
      'agentCmdOverrides',
      'agentDefaultArgs',
      'agentDefaultEnv',
      'agentPermissionDefault',
      'agentPermissionOverrides',
      'allowedUncHosts',
      'claudeManagedAccounts',
      'codexManagedAccounts',
      'nativeChatPermissionMode',
      'nativeChatShellEnvironmentVariables',
      'openInApplications',
      'pluginConsents',
      'settingsFileState',
      'telemetry',
      'terminalDefaultShell',
      'terminalQuickCommands'
    ]
    expect(unsafe.filter((key) => portable.includes(key))).toEqual([])
  })

  it('excludes settings that start differently for new and existing profiles', () => {
    expect(Object.keys(NEW_PROFILE_COHORT_SEEDS).filter((key) => portable.includes(key))).toEqual(
      []
    )
  })

  it('accepts every default, so a file Orca writes is one it can read', () => {
    const defaults = getDefaultSettings('/home/u')
    expect(
      PORTABLE_SETTING_KEYS.filter(
        (key) => defaults[key] !== undefined && !isValidPortableSetting(key, defaults[key])
      )
    ).toEqual([])
  })

  it('rejects values that would break the app', () => {
    expect(isValidPortableSetting('terminalFontSize', -1)).toBe(false)
    expect(isValidPortableSetting('terminalFontSize', '14')).toBe(false)
    expect(isValidPortableSetting('theme', 'neon')).toBe(false)
    expect(isValidPortableSetting('theme', null)).toBe(false)
    expect(isValidPortableSetting('uiLanguage', 'xx')).toBe(false)
    expect(isValidPortableSetting('defaultTuiAgent', 'rm')).toBe(false)
    expect(isValidPortableSetting('defaultTuiAgent', null)).toBe(true)
  })

  it('gives every setting its own name in the file, distinct from every key', () => {
    for (const key of PORTABLE_SETTING_KEYS) {
      const name = portableSettingName(key)
      expect(name).toMatch(/^[a-z]+\.[a-z][A-Za-z]*$/)
      expect(portableSettingNamed(name)).toBe(key)
      expect(isPortableSettingKey(name)).toBe(false)
    }
  })

  it('reads back what it writes', () => {
    const defaults = getDefaultSettings('/home/u')
    for (const key of PORTABLE_SETTING_KEYS) {
      const values = typeof defaults[key] === 'boolean' ? [true, false] : [defaults[key]]
      for (const value of values) {
        expect(fromSettingsFileValue(key, toSettingsFileValue(key, value))).toEqual(value)
      }
    }
  })

  it('translates values that the file says differently', () => {
    const translated = [
      ['skipDeleteWorktreeConfirm', true, false],
      ['skipDeleteAutomationConfirm', true, false],
      ['skipDeleteArtifactConfirm', true, false],
      ['skipDeleteChatConfirm', true, false],
      ['skipCloseTerminalWithRunningProcessConfirm', true, false],
      ['confirmClosePinnedTab', true, true],
      ['defaultTuiAgent', null, 'auto'],
      ['defaultTuiAgent', 'blank', 'none'],
      ['defaultTuiAgent', 'codex', 'codex'],
      ['ctrlTabOrderMode', 'mru', 'recent'],
      ['ctrlTabOrderMode', 'sequential', 'position'],
      ['prAutoRefresh', 'default', 'automatic'],
      ['prAutoRefresh', 'reduced', 'less-often'],
      ['prAutoRefresh', 'minimal', 'rarely'],
      ['prAutoRefresh', 'off', 'manual'],
      ['terminalShortcutPolicy', 'orca-first', 'orca'],
      ['terminalShortcutPolicy', 'terminal-first', 'terminal'],
      ['terminalLinkClickBehavior', 'actions', 'menu'],
      ['terminalUrlMiddleClickBehavior', 'actions', 'menu']
    ] as const
    for (const [key, own, inFile] of translated) {
      expect(toSettingsFileValue(key, own)).toBe(inFile)
      expect(fromSettingsFileValue(key, inFile)).toBe(own)
      expect(isValidPortableSetting(key, own)).toBe(true)
    }
    expect(
      isValidPortableSetting('ctrlTabOrderMode', fromSettingsFileValue('ctrlTabOrderMode', 'mru'))
    ).toBe(false)
  })
})
