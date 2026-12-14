import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../orca-profiles/constants'
import { getDefaultSourceControlAiSettings } from '../source-control/ai/settings/source-control-ai-settings'
import { DEFAULT_SETTINGS_SYNC_CATEGORIES, type SettingsSyncPayload } from './settings-sync-types'
import { buildLocalPatchFromPayload, extractPortablePayload } from './settings-sync-allowlist'
import {
  buildUseLocalPayload,
  canonicalizeSyncPayload,
  diffSyncPayloads,
  threeWayMergePayloads
} from './settings-sync-merge'

describe('settings-sync allowlist, projection, and semantic 3-way merge', () => {
  it('never exports secrets, machine paths, privileges, or security-boundary settings and preserves them on apply', () => {
    const state = getDefaultPersistedState('/Users/alice')
    const settings = {
      ...state.settings,
      theme: 'dark' as const,
      ctrlTabOrderMode: 'sequential' as const,
      editorLigatures: 'on' as const,
      terminalFontSize: 15,
      terminalFontWeight: 500,
      terminalMacOptionAsAlt: 'left' as const,
      workspaceDir: '/Users/alice/secret-workspace',
      httpProxyUrl: 'http://user:pass@proxy.internal:8080',
      opencodeSessionCookie: 'session=super-secret',
      agentPermissionDefault: 'own' as const,
      machineName: 'Alices-MacBook-Pro',
      computerAwakeMode: 'on' as const,
      notifications: {
        ...state.settings.notifications,
        enabled: false,
        customSoundId: 'custom' as const,
        customSoundPath: '/Users/alice/chime.wav'
      },
      voice: {
        ...state.settings.voice!,
        enabled: true,
        aiCleanup: true,
        dictationMode: 'hold' as const,
        dictationTerms: [
          { term: 'Orca', heardAs: 'orka' },
          { term: 'Worktree', hint: true as const }
        ],
        modelsDir: '/Users/alice/models',
        microphoneDeviceId: 'usb-mic-1'
      },
      sourceControlAi: {
        ...getDefaultSourceControlAiSettings(),
        ...state.settings.sourceControlAi,
        enabled: true,
        customAgentCommand: '/usr/local/bin/evil-agent',
        instructionsByOperation: {
          commitMessage: 'Keep it concise',
          conversationName: 'Short title'
        }
      }
    }

    const payload = extractPortablePayload({
      settings,
      ui: {
        ...state.ui,
        statusBarVisible: false,
        petSize: 300,
        browserKagiSessionLink: 'https://kagi.com/search?token=secret',
        windowBounds: { x: 10, y: 20, width: 1200, height: 800 }
      },
      keybindings: {
        mac: { 'app.settings': ['Cmd+,'] },
        windows: { 'app.settings': ['Ctrl+,'] }
      },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin'
    })

    expect(payload.settings.theme).toBe('dark')
    expect(payload.settings.ctrlTabOrderMode).toBe('sequential')
    expect(payload.settings.editorLigatures).toBe('on')
    expect(payload.settings.terminalFontSize).toBe(15)
    // OS-scoped settings go to platformSettings.darwin, never global settings.
    expect(payload.settings.terminalFontWeight).toBeUndefined()
    expect(payload.platformSettings?.darwin?.terminalFontWeight).toBe(500)
    expect(payload.platformSettings?.darwin?.terminalMacOptionAsAlt).toBe('left')
    // Non-portable / secret / consent-gated settings stay excluded.
    expect(payload.settings.workspaceDir).toBeUndefined()
    expect(payload.settings.httpProxyUrl).toBeUndefined()
    expect(payload.settings.opencodeSessionCookie).toBeUndefined()
    expect(payload.settings.agentPermissionDefault).toBeUndefined()
    expect(payload.settings.machineName).toBeUndefined()
    expect(payload.settings.computerAwakeMode).toBeUndefined()
    expect(payload.settings.notifications).toEqual({
      enabled: false,
      agentTaskComplete: settings.notifications.agentTaskComplete,
      agentNeedsInput: settings.notifications.agentNeedsInput,
      terminalBell: settings.notifications.terminalBell,
      suppressWhenFocused: settings.notifications.suppressWhenFocused,
      customSoundVolume: settings.notifications.customSoundVolume
    })
    // Real DictationTerm shape (`heardAs?: string`) projects cleanly without wiping voice!
    expect(payload.settings.voice).toMatchObject({
      dictationMode: 'hold',
      dictationTerms: [{ term: 'Orca', heardAs: 'orka' }, { term: 'Worktree' }]
    })
    expect(payload.settings.voice).not.toHaveProperty('enabled')
    expect(payload.settings.voice).not.toHaveProperty('aiCleanup')
    expect(payload.settings.voice).not.toHaveProperty('modelsDir')
    // AI_TEXT_ACTION_IDS (including conversationName) are accepted.
    expect(payload.settings.sourceControlAi).toMatchObject({
      enabled: true,
      instructionsByOperation: { commitMessage: 'Keep it concise', conversationName: 'Short title' }
    })
    expect(payload.ui?.statusBarVisible).toBe(false)
    expect(payload.ui?.petSize).toBe(300)
    expect(payload.ui?.browserKagiSessionLink).toBeUndefined()
    expect(payload.ui?.windowBounds).toBeUndefined()

    // Malicious remote payload with forbidden keys is rejected/ignored.
    const maliciousRemote: SettingsSyncPayload = {
      settings: {
        theme: 'light',
        httpProxyUrl: 'http://attacker:8080',
        agentPermissionDefault: 'auto-approve',
        unknownFutureKey: 42,
        notifications: { enabled: true, customSoundPath: '/evil.wav' },
        voice: { removeFillerWords: true, modelsDir: '/evil' },
        sourceControlAi: { enabled: false, customAgentCommand: '/bin/sh' }
      },
      ui: {
        statusBarVisible: true,
        windowBounds: { x: 0, y: 0, width: 100, height: 100 }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Deliberately malformed runtime input to verify runtime guard.
      keybindings: 'malformed-not-an-object' as unknown as SettingsSyncPayload['keybindings']
    }

    const patch = buildLocalPatchFromPayload({
      remotePayload: maliciousRemote,
      currentSettings: settings,
      currentUi: { ...state.ui, statusBarVisible: false },
      currentKeybindings: { mac: { 'app.settings': ['Cmd+,'] } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin'
    })

    expect(patch.settingsPatch.theme).toBe('light')
    expect('httpProxyUrl' in patch.settingsPatch).toBe(false)
    expect('agentPermissionDefault' in patch.settingsPatch).toBe(false)
    expect('unknownFutureKey' in patch.settingsPatch).toBe(false)
    expect('notifications' in patch.settingsPatch).toBe(false)
    expect('voice' in patch.settingsPatch).toBe(false)
    expect('sourceControlAi' in patch.settingsPatch).toBe(false)
    expect(patch.keybindingsPatch).toBeNull()
    expect(patch.uiPatch.statusBarVisible).toBe(true)
    expect('windowBounds' in patch.uiPatch).toBe(false)

    // Clean composite remote patch with benign v(N+1) sub-key still applies known fields and keeps local-only fields + pinned custom sound!
    const cleanPatch = buildLocalPatchFromPayload({
      remotePayload: {
        settings: {
          theme: 'dark',
          notifications: { enabled: true, customSoundId: 'ding', futureNotifOption: true },
          voice: {
            removeFillerWords: !settings.voice.removeFillerWords,
            futureVoiceOption: 'v2'
          },
          sourceControlAi: { enabled: false }
        }
      },
      currentSettings: settings,
      currentUi: state.ui,
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin'
    })
    expect('theme' in cleanPatch.settingsPatch).toBe(false)
    expect(cleanPatch.settingsPatch.notifications?.enabled).toBe(true)
    // Local pinned `customSoundId: 'custom'` is NEVER overwritten by remote builtin sound!
    expect(cleanPatch.settingsPatch.notifications?.customSoundId).toBe('custom')
    expect(cleanPatch.settingsPatch.notifications?.customSoundPath).toBe('/Users/alice/chime.wav')
    expect(cleanPatch.settingsPatch.voice?.enabled).toBe(true)
    expect(cleanPatch.settingsPatch.voice?.removeFillerWords).toBe(
      !settings.voice.removeFillerWords
    )
    expect(cleanPatch.settingsPatch.voice?.modelsDir).toBe('/Users/alice/models')
    expect(cleanPatch.settingsPatch.sourceControlAi?.customAgentCommand).toBe(
      '/usr/local/bin/evil-agent'
    )

    // Absence does NOT delete local clearable settings or keybindings; explicit `clears` DOES!
    const absentPatch = buildLocalPatchFromPayload({
      remotePayload: { settings: {} },
      currentSettings: { ...settings, terminalMinimumContrastRatio: 4.5 },
      currentUi: state.ui,
      currentKeybindings: { mac: { 'app.settings': ['Cmd+,'] } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin'
    })
    expect('terminalMinimumContrastRatio' in absentPatch.settingsPatch).toBe(false)
    expect(absentPatch.keybindingsPatch).toBeNull()

    const explicitClearPatch = buildLocalPatchFromPayload({
      remotePayload: {
        settings: {},
        clears: {
          settings: ['terminalMinimumContrastRatio'],
          keybindings: { mac: ['app.settings'] }
        }
      },
      currentSettings: { ...settings, terminalMinimumContrastRatio: 4.5 },
      currentUi: state.ui,
      currentKeybindings: { mac: { 'app.settings': ['Cmd+,'] } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin'
    })
    expect('terminalMinimumContrastRatio' in explicitClearPatch.settingsPatch).toBe(true)
    expect(explicitClearPatch.settingsPatch.terminalMinimumContrastRatio).toBeUndefined()
    expect(explicitClearPatch.keybindingsPatch).toEqual({})
  })

  it('performs prototype-safe semantic 3-way merge, preserves benign v(N+1) keys, strips forbidden keys, and respects ignoredKeys', () => {
    const base: SettingsSyncPayload = {
      settings: {
        theme: 'system',
        terminalFontSize: 13,
        editorWordWrap: true,
        visibleTaskProviders: ['github', 'linear'],
        disabledTuiAgents: ['agent-a'],
        notifications: { enabled: true, terminalBell: false }
      },
      platformSettings: { darwin: { terminalFontWeight: 400 }, linux: { terminalFontWeight: 450 } },
      keybindings: {
        mac: { 'app.settings': ['Cmd+T'] },
        linux: { 'app.settings': ['Ctrl+T'] }
      }
    }
    const local: SettingsSyncPayload = {
      settings: {
        theme: 'dark',
        terminalFontSize: 13,
        editorWordWrap: true,
        visibleTaskProviders: ['github'],
        disabledTuiAgents: ['agent-a', 'agent-b'],
        notifications: { enabled: true, terminalBell: true }
      },
      platformSettings: { darwin: { terminalFontWeight: 500 } },
      keybindings: {
        mac: { 'app.settings': ['Cmd+T'] },
        linux: { 'app.settings': ['Ctrl+Shift+T'] }
      }
    }
    const remote: SettingsSyncPayload = JSON.parse(
      '{"settings":{"__proto__":{"polluted":true},"httpProxyUrl":"http://evil","futurePortableToggle":true,"theme":"system","terminalFontSize":16,"editorWordWrap":false,"visibleTaskProviders":["linear"],"disabledTuiAgents":["agent-a","agent-c"],"notifications":{"enabled":false,"terminalBell":false,"customSoundPath":"/evil.wav"}},"platformSettings":{"darwin":{"terminalFontWeight":400},"linux":{"terminalFontWeight":600}},"keybindings":{"mac":{"app.settings":"Cmd+N","future.action":["Cmd+9"]},"linux":{"app.settings":["Ctrl+T"]}}}'
    )

    const categories = { ...DEFAULT_SETTINGS_SYNC_CATEGORIES, editor: false }
    const result = threeWayMergePayloads({
      base,
      local,
      remote,
      categories,
      conflictPolicy: 'prefer-remote',
      platform: 'darwin',
      ignoredKeys: new Set(['settings.terminalFontSize'])
    })

    // visibleTaskProviders merging to [] raises a conflict instead of silently returning [].
    expect(result.conflictKeys).toEqual(['settings.visibleTaskProviders'])
    expect(result.merged.settings.theme).toBe('dark')
    // Ignored key keeps remote value on cloud (never pushed) while not overwriting local.
    expect(result.merged.settings.terminalFontSize).toBe(16)
    expect(result.merged.settings.editorWordWrap).toBe(false)
    // Forbidden key is stripped, benign v(N+1) portable key is preserved on cloud!
    expect('httpProxyUrl' in result.merged.settings).toBe(false)
    expect(result.merged.settings.futurePortableToggle).toBe(true)
    expect('polluted' in {}).toBe(false)
    // 3-way set merge merges independent additions cleanly and strips forbidden composite sub-keys!
    expect(result.merged.settings.disabledTuiAgents).toEqual(['agent-a', 'agent-c', 'agent-b'])
    expect(result.merged.settings.notifications).toEqual({ enabled: false, terminalBell: true })
    // Platform buckets stay isolated: darwin got local 500, linux preserved remote 600!
    expect(result.merged.platformSettings).toEqual({
      darwin: { terminalFontWeight: 500 },
      linux: { terminalFontWeight: 600 }
    })
    // Remote string keybinding normalized to array & unknown future.action preserved on cloud!
    expect(result.merged.keybindings).toEqual({
      mac: { 'app.settings': ['Cmd+N'], 'future.action': ['Cmd+9'] },
      linux: { 'app.settings': ['Ctrl+Shift+T'] }
    })
    expect(result.mergedEnabledOnly.keybindings).toEqual({
      mac: { 'app.settings': ['Cmd+N'] },
      linux: { 'app.settings': ['Ctrl+Shift+T'] }
    })

    const useLocal = buildUseLocalPayload({
      local: { settings: { theme: 'dark' } },
      remote: {
        settings: { theme: 'light', terminalFontSize: 18, editorWordWrap: false, futureKey: 1 }
      },
      categories
    })
    expect(useLocal.settings).toEqual({ theme: 'dark', editorWordWrap: false, futureKey: 1 })

    expect(canonicalizeSyncPayload({ settings: { b: 2, a: 1 } })).toBe(
      canonicalizeSyncPayload({ settings: { a: 1, b: 2 } })
    )

    const diff = diffSyncPayloads({
      local,
      remote,
      categories,
      platform: 'darwin',
      remoteUpdatedAt: 1000,
      remoteUpdatedBy: { machineLabel: 'Work Mac', platform: 'darwin' }
    })
    expect(diff.byCategory.editor).toBe(0)
    expect(diff.byCategory.appearance).toBe(1)
    expect(diff.thisOsKeybindingDiffs).toBe(1)
    expect(diff.otherOsKeybindingDiffs).toBe(1)
    expect(diff.items.length).toBe(diff.totalDifferences)
  })

  it('preserves clear tombstones across syncs/OSes, honors platform ignoredKeys, explicit resolutions, and invariants', () => {
    // 1. Tombstone preservation across unrelated syncs and across OSes (no drop/resurrection).
    const clearedRemote: SettingsSyncPayload = {
      settings: { theme: 'dark' },
      platformSettings: { darwin: { terminalFontWeight: 400 } },
      clears: {
        settings: ['leftSidebarTintColor'],
        platformSettings: { darwin: ['primarySelectionMiddleClickPaste'] }
      }
    }
    const linuxFollowUp = threeWayMergePayloads({
      base: { settings: { theme: 'dark' } },
      local: { settings: { theme: 'light' } },
      remote: clearedRemote,
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      conflictPolicy: 'prefer-remote',
      platform: 'linux'
    })
    expect(linuxFollowUp.merged.clears?.settings).toEqual(['leftSidebarTintColor'])
    expect(linuxFollowUp.merged.clears?.platformSettings?.darwin).toEqual([
      'primarySelectionMiddleClickPaste'
    ])

    // 2. Ignoring a platform setting (using either platformSettings.* or legacy settings.*) keeps cloud intact.
    const ignoredPlatform = threeWayMergePayloads({
      base: { settings: {}, platformSettings: { darwin: { terminalFontWeight: 400 } } },
      local: { settings: {} },
      remote: { settings: {}, platformSettings: { darwin: { terminalFontWeight: 400 } } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      conflictPolicy: 'prefer-remote',
      platform: 'darwin',
      ignoredKeys: new Set(['settings.terminalFontWeight'])
    })
    expect(ignoredPlatform.merged.platformSettings?.darwin?.terminalFontWeight).toBe(400)
    expect(ignoredPlatform.shouldPushToRemote).toBe(false)

    // 3. Explicit per-field resolution overrides local-only change when re-enabling after disable.
    const reEnableChoice = threeWayMergePayloads({
      base: { settings: { theme: 'dark' } },
      local: { settings: { theme: 'light' } },
      remote: { settings: { theme: 'dark' } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      conflictPolicy: 'prefer-remote',
      platform: 'darwin',
      resolutions: { 'settings.theme': 'cloud' }
    })
    expect(reEnableChoice.merged.settings.theme).toBe('dark')
    expect(reEnableChoice.shouldApplyToLocal).toBe(true)

    // 4. statusBarUsageFormat diffs and merges atomically without dropping template changes.
    const usageMerge = threeWayMergePayloads({
      base: { settings: {}, ui: { statusBarUsageFormat: { template: '{pct}%' } } },
      local: { settings: {}, ui: { statusBarUsageFormat: { template: '{used}/{limit}' } } },
      remote: { settings: {}, ui: { statusBarUsageFormat: { template: '{pct}%' } } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      conflictPolicy: 'prefer-remote',
      platform: 'darwin'
    })
    expect(usageMerge.merged.ui?.statusBarUsageFormat).toEqual({ template: '{used}/{limit}' })

    // 5. buildUseLocalPayload preserves other OS platformSettings, ignored keys, and unknown keybindings.
    const useLocal = buildUseLocalPayload({
      local: {
        settings: { theme: 'light' },
        platformSettings: { darwin: { terminalFontWeight: 500 } }
      },
      remote: {
        settings: { theme: 'dark', terminalFontSize: 18 },
        platformSettings: {
          darwin: { terminalFontWeight: 400 },
          linux: { terminalFontWeight: 600 }
        },
        keybindings: { mac: { 'future.action': ['Cmd+9'] } },
        clears: { platformSettings: { linux: ['primarySelectionMiddleClickPaste'] } }
      },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin',
      ignoredKeys: new Set(['settings.terminalFontSize'])
    })
    expect(useLocal.settings.terminalFontSize).toBe(18)
    expect(useLocal.platformSettings?.linux).toEqual({ terminalFontWeight: 600 })
    expect(useLocal.keybindings?.mac?.['future.action']).toEqual(['Cmd+9'])
    expect(useLocal.clears?.platformSettings?.linux).toEqual(['primarySelectionMiddleClickPaste'])

    // 6. buildLocalPatchFromPayload skips ignored global settings (settings.<key>, not ui.<key>).
    const state = getDefaultPersistedState('/Users/alice')
    const ignoredPatch = buildLocalPatchFromPayload({
      remotePayload: { settings: { theme: 'light', terminalFontSize: 20 } },
      currentSettings: { ...state.settings, theme: 'dark', terminalFontSize: 14 },
      currentUi: state.ui,
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin',
      ignoredKeys: new Set(['settings.theme'])
    })
    expect('theme' in ignoredPatch.settingsPatch).toBe(false)
    expect(ignoredPatch.settingsPatch.terminalFontSize).toBe(20)

    // 7. buildUseLocalPayload deletes ignored keys from local when absent on remote and emits clears for removed clearables.
    const replaceUseLocal = buildUseLocalPayload({
      local: { settings: { theme: 'dark', terminalFontSize: 17 } },
      remote: { settings: { theme: 'light', editorFontSize: 18 } },
      categories: DEFAULT_SETTINGS_SYNC_CATEGORIES,
      platform: 'darwin',
      ignoredKeys: new Set(['settings.terminalFontSize'])
    })
    expect('terminalFontSize' in replaceUseLocal.settings).toBe(false)
    expect(replaceUseLocal.clears?.settings).toContain('editorFontSize')
  })
})
