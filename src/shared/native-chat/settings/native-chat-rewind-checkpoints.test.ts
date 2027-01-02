import { describe, expect, it } from 'vitest'
import {
  normalizeRewindCheckpointsRepoOverride,
  resolveRepoRewindCheckpointsEnabled,
  resolveRewindCheckpointsEnabled
} from './native-chat-rewind-checkpoints'
import {
  PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS,
  resolveHostOwnedSetting
} from '../../settings/host-owned-settings'
import {
  isValidPortableSetting,
  portableSettingName
} from '../../settings/settings-file/portable-settings'
import { sanitizeRepoUpdate } from '../../rpc-contract/projects/repo-update'

describe('resolveRewindCheckpointsEnabled', () => {
  it('defaults to enabled when neither global nor project override is set', () => {
    expect(resolveRewindCheckpointsEnabled({})).toEqual({
      enabled: true,
      source: 'global'
    })
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: undefined,
        projectOverrides: undefined,
        projectId: 'proj-1'
      })
    ).toEqual({
      enabled: true,
      source: 'global'
    })
  })

  it('follows global false when project inherits or has no override', () => {
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: false,
        projectOverrides: { 'proj-1': 'inherit' },
        projectId: 'proj-1'
      })
    ).toEqual({
      enabled: false,
      source: 'global'
    })
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: false,
        projectOverrides: { 'proj-other': 'enabled' },
        projectId: 'proj-1'
      })
    ).toEqual({
      enabled: false,
      source: 'global'
    })
  })

  it('lets a project override re-enable checkpoints when global is disabled', () => {
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: false,
        projectOverrides: { 'proj-1': 'enabled' },
        projectId: 'proj-1'
      })
    ).toEqual({
      enabled: true,
      source: 'project'
    })
  })

  it('lets a project override disable checkpoints when global is enabled', () => {
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: true,
        projectOverrides: { 'proj-1': 'disabled' },
        projectId: 'proj-1'
      })
    ).toEqual({
      enabled: false,
      source: 'project'
    })
  })

  it('ignores blank or prototype project ids safely', () => {
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: false,
        projectOverrides: { 'proj-1': 'enabled' },
        projectId: '   '
      })
    ).toEqual({
      enabled: false,
      source: 'global'
    })
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: true,
        projectOverrides: {},
        projectId: 'toString'
      })
    ).toEqual({
      enabled: true,
      source: 'global'
    })
    expect(
      resolveRewindCheckpointsEnabled({
        globalEnabled: true,
        projectOverrides: {},
        projectId: '__proto__'
      })
    ).toEqual({
      enabled: true,
      source: 'global'
    })
  })
})

describe('rewind checkpoint override normalization and contracts', () => {
  it('normalizes valid repo overrides and drops inherit or malformed values', () => {
    expect(normalizeRewindCheckpointsRepoOverride('enabled')).toBe('enabled')
    expect(normalizeRewindCheckpointsRepoOverride('disabled')).toBe('disabled')
    expect(normalizeRewindCheckpointsRepoOverride('inherit')).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride(null)).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride(undefined)).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride(true)).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride(false)).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride(42)).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride('off')).toBeUndefined()
    expect(normalizeRewindCheckpointsRepoOverride({})).toBeUndefined()
  })

  it('resolves repo overrides directly with malformed fallback to global', () => {
    expect(
      resolveRepoRewindCheckpointsEnabled({ globalEnabled: true, repoOverride: 'disabled' })
    ).toEqual({ enabled: false, source: 'project' })
    expect(
      resolveRepoRewindCheckpointsEnabled({ globalEnabled: false, repoOverride: 'enabled' })
    ).toEqual({ enabled: true, source: 'project' })
    expect(
      resolveRepoRewindCheckpointsEnabled({ globalEnabled: false, repoOverride: 'bogus' })
    ).toEqual({ enabled: false, source: 'global' })
  })

  it('sanitizes repo updates for rewindCheckpoints including inherit/null clearing and malformed drops', () => {
    expect(sanitizeRepoUpdate({ rewindCheckpoints: 'enabled' })).toStrictEqual({
      rewindCheckpoints: 'enabled'
    })
    expect(sanitizeRepoUpdate({ rewindCheckpoints: 'disabled' })).toStrictEqual({
      rewindCheckpoints: 'disabled'
    })
    expect(sanitizeRepoUpdate({ rewindCheckpoints: 'inherit' })).toStrictEqual({
      rewindCheckpoints: null
    })
    expect(sanitizeRepoUpdate({ rewindCheckpoints: null })).toStrictEqual({
      rewindCheckpoints: null
    })
    expect(sanitizeRepoUpdate({ rewindCheckpoints: undefined })).toStrictEqual({
      rewindCheckpoints: undefined
    })
    expect(sanitizeRepoUpdate({ rewindCheckpoints: 'invalid' })).toStrictEqual({})
    expect(sanitizeRepoUpdate({ rewindCheckpoints: false })).toStrictEqual({})
  })

  it('registers nativeChatRewindCheckpoints as a host-owned, portable, desktop-only-write setting defaulting to true', () => {
    expect(resolveHostOwnedSetting({}, 'nativeChatRewindCheckpoints')).toBe(true)
    expect(
      resolveHostOwnedSetting({ nativeChatRewindCheckpoints: false }, 'nativeChatRewindCheckpoints')
    ).toBe(false)
    expect(
      resolveHostOwnedSetting(
        { nativeChatRewindCheckpoints: 'invalid' },
        'nativeChatRewindCheckpoints'
      )
    ).toBe(true)
    expect(portableSettingName('nativeChatRewindCheckpoints')).toBe('chat.rewindCheckpoints')
    expect(isValidPortableSetting('nativeChatRewindCheckpoints', true)).toBe(true)
    expect(isValidPortableSetting('nativeChatRewindCheckpoints', false)).toBe(true)
    expect(isValidPortableSetting('nativeChatRewindCheckpoints', 'off')).toBe(false)
    expect(PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS).toContain('nativeChatRewindCheckpoints')
  })
})
